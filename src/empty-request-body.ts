/** Accept an absent body or an actually empty transport stream.
 * Never buffer request content. Reject the first nonempty chunk and
 * malformed length metadata; do not treat whitespace or "{}" as empty.
 */
export async function hasEmptyRequestBody(request: Request): Promise<boolean> {
  const declared = request.headers.get("content-length");
  if (declared !== null && declared !== "0") return false;
  if (request.body === null) return true;
  const reader = request.body.getReader();
  try {
    for (let count = 0; count < 16; count++) {
      const {done, value} = await reader.read();
      if (done) return true;
      if (value.byteLength !== 0) {
        void reader.cancel().catch(() => {});
        return false;
      }
    }
    void reader.cancel().catch(() => {});
    return false;
  } finally {
    reader.releaseLock();
  }
}
