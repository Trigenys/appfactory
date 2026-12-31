# Linux/amd64 manifest from the official Python Docker Hub listing.
FROM python:3.12-bookworm@sha256:b22e52bebdec5808415a214c52d9d46018095cdd48f998fb547ff481e5c8bbba
RUN set -eux; python -m venv /opt/venv; \
    /opt/venv/bin/pip download --no-deps --only-binary=:all: --dest /tmp/wheels opencanary==0.9.10; \
    echo '5d745ed88ca92db0096c6811af0a893461df9ec6672bdd0bc58fc28114752486  /tmp/wheels/opencanary-0.9.10-py3-none-any.whl' | sha256sum -c -; \
    /opt/venv/bin/pip install --no-cache-dir /tmp/wheels/opencanary-0.9.10-py3-none-any.whl; \
    /opt/venv/bin/pip check; rm -rf /tmp/wheels
RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin canarylab
COPY opencanary.conf /etc/opencanaryd/opencanary.conf
COPY exercise.py /opt/lab/exercise.py
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1
WORKDIR /opt/lab
USER 10001:10001
ENTRYPOINT ["/opt/venv/bin/python","/opt/lab/exercise.py"]
