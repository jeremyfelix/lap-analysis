'use strict';
const fs = require('node:fs');
/* a Blob-like over a file on disk that only reads the slices asked for */
function fileBlob(path) {
  const size = fs.statSync(path).size;
  return {
    size,
    slice(a, b) {
      return { async arrayBuffer() {
        const len = Math.max(0, Math.min(b, size) - a), buf = new Uint8Array(len), fd = fs.openSync(path, 'r');
        try { fs.readSync(fd, buf, 0, len, a); } finally { fs.closeSync(fd); }
        return buf.buffer;
      } };
    }
  };
}
module.exports = { fileBlob };
