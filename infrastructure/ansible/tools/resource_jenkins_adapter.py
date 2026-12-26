"""Read-only synthetic Jenkins snapshot adapter; no HTTP/SDK/credential use.

The caller/collector supplies authorized node/job context and snapshots. A
queue item can vanish before its build ends: correlate by Run.queueId, not URL
or disappearance. Jenkins observations never prove scope termination or cost.

Upstream references (no dependency adoption):
https://www.jenkins.io/doc/book/using/remote-access-api/
https://github.com/jenkinsci/jenkins/blob/master/core/src/main/java/hudson/model/Run.java
https://github.com/pycontribs/jenkinsapi
"""
import unicodedata

from resource_jenkins_evidence import request_id

_MAX = 2**53 - 1
_RESULTS = {"SUCCESS", "FAILURE", "UNSTABLE", "ABORTED", "NOT_BUILT"}


def _identity(value, limit=128):
    return (isinstance(value, str) and 0 < len(value) <= limit
            and value == value.strip()
            and not any(unicodedata.category(ch).startswith("C") for ch in value))


def _integer(value, minimum=1, maximum=_MAX):
    return type(value) is int and minimum <= value <= maximum


def _snapshot(snapshot, field, controller_id, now, max_age):
    if snapshot is None:
        return None, [], "snapshot-missing"
    if not isinstance(snapshot, dict) or not _integer(snapshot.get("observed_ms")):
        raise ValueError("invalid snapshot metadata")
    if snapshot.get("controller_id") != controller_id:
        raise ValueError("snapshot controller mismatch")
    if snapshot.get("complete") is not True:
        return snapshot["observed_ms"], [], "snapshot-incomplete"
    rows = snapshot.get(field)
    if not isinstance(rows, list) or len(rows) > 5000:
        raise ValueError("invalid snapshot extent")
    observed = snapshot["observed_ms"]
    if not 0 <= now - observed <= max_age:
        return observed, [], "snapshot-not-current"
    return observed, rows, None


def _bindings(controller_id, bindings):
    if not _identity(controller_id) or not isinstance(bindings, dict) or len(bindings) > 500:
        raise ValueError("invalid trusted binding inventory")
    result = {}
    for queue_id, binding in bindings.items():
        if not _integer(queue_id) or not isinstance(binding, dict):
            raise ValueError("invalid queue binding")
        run = dict(controller_id=controller_id, job_id=binding.get("job_id"), queue_id=queue_id,
                   attempt=binding.get("attempt"), revision=binding.get("revision"))
        identity = request_id(run)
        eligible = binding.get("eligible")
        memory, priority = binding.get("memory"), binding.get("priority")
        if (not _integer(memory, maximum=10**12) or not _integer(priority, maximum=100)
                or not isinstance(eligible, list) or len(eligible) > 100
                or any(not _identity(n) for n in eligible) or len(set(eligible)) != len(eligible)):
            raise ValueError("invalid trusted resource policy")
        job = dict(id=identity, memory=memory, priority=priority, eligible=sorted(eligible))
        if "predicted_bytes" in binding:
            predicted = binding["predicted_bytes"]
            if not _integer(predicted, minimum=0, maximum=10**12):
                raise ValueError("invalid trusted memory prediction")
            job["predicted_bytes"] = predicted
        assignment = binding.get("assignment")
        if assignment is not None:
            fields = {"agent_id", "jenkins_node_name", "scope_id", "budget_id"}
            if not isinstance(assignment, dict) or set(assignment) != fields or any(
                    not _identity(assignment[k]) for k in fields):
                raise ValueError("invalid trusted assignment")
        result[queue_id] = (run, job, assignment)
    return result


def _by_queue(rows, trusted, kind):
    result = {}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("invalid snapshot row")
        queue_id = row.get("id" if kind == "queue" else "queueId")
        # Jenkins may expose a Run with unknown queue origin (-1). It cannot
        # correlate to any trusted request and must never create a new one.
        if kind == "build" and type(queue_id) is int and queue_id == -1:
            continue
        if not _integer(queue_id):
            raise ValueError("invalid snapshot queue identity")
        if queue_id not in trusted:
            continue

        run = trusted[queue_id][0]
        if kind == "queue":
            task = row.get("task")
            if not isinstance(task, dict) or task.get("fullName") != run["job_id"]:
                raise ValueError("queue job identity mismatch")
            executable = row.get("executable")
            number = None
            if executable is not None:
                if not isinstance(executable, dict) or not _integer(executable.get("number")):
                    raise ValueError("invalid queue executable")
                number = executable["number"]
            flags = [row.get("buildable"), row.get("blocked"), row.get("stuck"), row.get("cancelled", False)]
            if any(type(flag) is not bool for flag in flags):
                raise ValueError("missing or invalid queue flags")
            projection = dict(number=number, buildable=flags[0], blocked=flags[1],
                              stuck=flags[2], cancelled=flags[3])
        else:
            # job_id is the authorized collector's canonical job fullName
            # from endpoint context, not Run displayName or an arbitrary URL.
            if row.get("job_id") != run["job_id"]:
                raise ValueError("build job identity mismatch")
            number, building, result_value, node = (row.get(k) for k in ("number","building","result","builtOn"))
            if not _integer(number) or type(building) is not bool:
                raise ValueError("invalid build status")
            if result_value is not None and (not isinstance(result_value, str) or result_value not in _RESULTS):
                raise ValueError("invalid build result")
            if node is not None and node != "" and not _identity(node):
                raise ValueError("invalid build node")
            projection = dict(number=number, building=building, result=result_value, node=node)
        if queue_id in result and result[queue_id] != projection:
            raise ValueError("conflicting snapshot rows")
        result[queue_id] = projection
    return result


def normalize(queue_snapshot, build_snapshot, *, controller_id, bindings, now_ms, max_age_ms):
    """Map authoritative-context JSON fixtures into shadow jobs and observations.

    bindings maps authorized queue IDs to immutable job/revision/attempt and
    resource policy. Assignment, if known, comes from independent trusted
    correlation and binds agent_id, jenkins_node_name, scope_id and budget_id.
    The collector must provide complete bounded queue/build snapshots for its
    authorized scope; metadata must bind controller_id and complete=True.
    Timestamps are collector observations, not enqueue times.
    The build snapshot must be at least as recent as the queue snapshot before
    a queued job is proposed. This is still not an atomic live admission check.

    Extra raw fields (URLs, parameters, actions, descriptions) are ignored.
    Snapshot reports are not authenticated R21 events or R25 process evidence.
    """
    if not _integer(now_ms) or not _integer(max_age_ms):
        raise ValueError("invalid snapshot clock")
    trusted = _bindings(controller_id, bindings)
    queue_time, queue_rows, queue_error = _snapshot(queue_snapshot, "items", controller_id, now_ms, max_age_ms)
    build_time, build_rows, build_error = _snapshot(build_snapshot, "builds", controller_id, now_ms, max_age_ms)
    queues = _by_queue(queue_rows, trusted, "queue")
    builds = _by_queue(build_rows, trusted, "build")
    jobs, reasons, observations, corroboration = [], {}, {}, {}
    for queue_id, (run, job, assignment) in sorted(trusted.items()):
        rid = job["id"]
        queue, build = queues.get(queue_id), builds.get(queue_id)
        state = "unknown"
        reason = "snapshot-inconsistent"
        if queue_error or build_error:
            reason = queue_error or build_error
        elif queue and build and (queue["cancelled"] or
                                  (queue["number"] is not None and queue["number"] != build["number"])):
            reason = "queue-build-conflict"
        elif build:
            if build["building"]:
                state, reason = "running-reported", "already-running"
            elif build["result"] is not None:
                state, reason = "terminal-reported", "terminal-needs-reconciliation"
                if assignment and build["node"] == assignment["jenkins_node_name"]:
                    corroboration[rid] = dict(expected_run=dict(run), expected_agent_id=assignment["agent_id"],
                                              expected_scope_id=assignment["scope_id"],
                                              expected_budget_id=assignment["budget_id"],
                                              build_number=build["number"], result=build["result"],
                                              observed_ms=build_time, terminal_confirmed=False,
                                              release_authorized=False)
                else:
                    reason = "terminal-assignment-unknown"
            else:
                reason = "build-status-unknown"
        elif queue:
            if queue["cancelled"]:
                state, reason = "queue-cancelled-reported", "cancellation-needs-reconciliation"
            elif queue["number"] is not None:
                state, reason = "dispatch-reported", "build-missing-after-dispatch"
            elif build_time < queue_time:
                reason = "build-snapshot-precedes-queue"
            elif assignment is not None:
                reason = "existing-assignment-needs-reconciliation"
            elif queue["buildable"] and not queue["blocked"] and not queue["stuck"] and job["eligible"]:
                state, reason = "queued", None
                jobs.append(job)
            else:
                state, reason = "queued", "queue-not-eligible"
        else:
            reason = "queue-and-build-missing"

        observations[rid] = dict(expected_run=dict(run), state=state,
                                 queue_observed_ms=queue_time, build_observed_ms=build_time,
                                 build_number=build["number"] if build is not None else
                                     queue["number"] if queue is not None else None)
        if reason is not None:
            reasons[rid] = reason
    return dict(mode="shadow", execution_authorized=False, release_authorized=False,
                jobs=sorted(jobs, key=lambda job: job["id"]), deferred=dict(sorted(reasons.items())),
                observations=dict(sorted(observations.items())), corroboration=dict(sorted(corroboration.items())))
