(function () {
  const bridge = window.PaseoWatchDownloads;
  if (window !== window.top || !bridge || window.__paseoWatchDownload) return;

  let queue = Promise.resolve();
  let pendingReply;
  let nextId = 0;

  bridge.onmessage = function (event) {
    if (pendingReply) pendingReply(event.data);
  };

  function send(message) {
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        pendingReply = undefined;
        reject(new Error("Download timed out"));
      }, 180000);
      pendingReply = function (reply) {
        clearTimeout(timer);
        pendingReply = undefined;
        resolve(reply === "ok");
      };
      bridge.postMessage(JSON.stringify(message));
    });
  }

  function readChunk(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () {
        resolve(reader.result.slice(reader.result.indexOf(",") + 1));
      };
      reader.onerror = reader.onabort = reject;
      reader.readAsDataURL(blob);
    });
  }

  window.__paseoWatchDownload = function (url, name, mimeType) {
    if (url.indexOf("blob:") !== 0 && url.indexOf("data:") !== 0) return;
    // Start fetching during the click. The page may revoke the object URL shortly afterwards.
    const content = fetch(url).then(function (response) {
      return response.ok ? response.blob() : null;
    }).catch(function () { return null; });
    const id = Date.now() + "-" + (++nextId);
    queue = queue.then(async function () {
      try {
        const blob = await content;
        if (!blob) throw new Error("Download content is unavailable");
        const accepted = await send({
          op: "begin", id, name: (name || "").slice(0, 1024),
          mimeType: (blob.type || mimeType || "").slice(0, 250), size: blob.size
        });
        if (!accepted) return;
        const chunkSize = 256 * 1024;
        for (let offset = 0; offset < blob.size; offset += chunkSize) {
          const bytes = await readChunk(blob.slice(offset, offset + chunkSize));
          if (!await send({ op: "chunk", id, bytes })) return;
        }
        await send({ op: "finish", id });
      } catch (_) {
        bridge.postMessage(JSON.stringify({ op: "abort", id }));
      }
    });
  };

  window.addEventListener("click", function (event) {
    const anchor = event.target && event.target.closest && event.target.closest("a[download]");
    if (!anchor || !/^(blob|data):/i.test(anchor.href)) return;
    event.preventDefault();
    window.__paseoWatchDownload(anchor.href, anchor.download);
  }, true);
})();
