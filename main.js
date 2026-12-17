const { Plugin, Modal, TFile, Notice, normalizePath } = require("obsidian");
const fs = require("fs");
const nodePath = require("path");

const MD_RE = /!\[([^\]\n]*)\]\(<?(file:\/\/[^)>\s]+)>?\)/g;
const IMG_RE = /<img\b[^>]*?\ssrc=["'](file:\/\/[^"']+)["'][^>]*>/gi;
const WIKI_EMBED_RE = /!\[\[([^\]|#^\n]+)[^\]\n]*\]\]/g;
const MD_EMBED_RE = /!\[[^\]\n]*\]\(<?([^)>\n]+?)>?(?:\s+"[^"]*")?\)/g;
const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif", "tif", "tiff", "heic"]);

class DeleteImagesModal extends Modal {
  constructor(app, files, onDone) { super(app); this.files = files; this.onDone = onDone; this.choice = false; }
  onOpen() {
    const { contentEl } = this;
    this.titleEl.setText("Delete the images too?");
    contentEl.createEl("p", { text: `${this.files.length} image(s) are no longer used anywhere in your vault:` });
    const grid = contentEl.createDiv();
    grid.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;max-height:50vh;overflow:auto;margin-bottom:12px";
    for (const f of this.files) {
      const cell = grid.createDiv();
      cell.style.cssText = "width:120px;font-size:var(--font-ui-smaller);word-break:break-all";
      const img = cell.createEl("img");
      img.src = this.app.vault.getResourcePath(f);
      img.style.cssText = "width:120px;height:90px;object-fit:contain;background:var(--background-secondary);border-radius:4px";
      cell.createDiv({ text: f.path });
    }
    const row = contentEl.createDiv({ cls: "modal-button-container" });
    const keep = row.createEl("button", { text: "Keep them" });
    keep.onclick = () => { this.choice = false; this.close(); };
    const del = row.createEl("button", { text: "Delete images", cls: "mod-warning" });
    del.onclick = () => { this.choice = true; this.close(); };
    window.setTimeout(() => keep.focus(), 0);
  }
  onClose() { this.contentEl.empty(); this.onDone(this.choice); }
}

module.exports = class ObsidianPlus extends Plugin {
  async onload() {
    this.copied = new Map();   // source fs path -> Promise<TFile|null>
    this.busy = new Set();

    this.registerEvent(this.app.workspace.on("editor-paste", (evt, editor, info) => {
      const src = (info && info.file) || this.app.workspace.getActiveFile();
      window.setTimeout(() => this.fixEditor(editor, src), 400);
    }));
    this.refs = new Map();      // note/canvas path -> Set of image paths it embeds
    this.pending = new Set();   // image paths that may have become unused
    this.registerEvent(this.app.vault.on("modify", (f) => { this.fixFile(f); this.updateRefs(f); }));
    this.registerEvent(this.app.vault.on("create", (f) => { this.fixFile(f); this.updateRefs(f); }));
    this.registerEvent(this.app.vault.on("delete", (f) => this.onDeleted(f)));
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => {
      if (this.refs.has(oldPath)) { this.refs.set(f.path, this.refs.get(oldPath)); this.refs.delete(oldPath); }
    }));
    this.app.workspace.onLayoutReady(async () => {
      for (const f of this.app.vault.getFiles()) this.fixFile(f);
      for (const f of this.app.vault.getFiles()) await this.updateRefs(f, true);
    });
    // Canvas: check cards of open canvases every second and fix them in place.
    this.registerInterval(window.setInterval(() => this.fixOpenCanvases(), 1000));
    // Copy image: Obsidian's own "Copy image" fails here, so take its menu item over.
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFile) || !IMAGE_EXT.has(file.extension.toLowerCase())) return;
      let found = false;
      for (const it of menu.items || []) {
        const t = it.titleEl && it.titleEl.textContent;
        if (t && /^copy image$/i.test(t.trim())) { it.callback = () => this.copyImage(file); found = true; }
      }
      if (!found) menu.addItem((i) => i.setTitle("Copy image").setIcon("lucide-copy").onClick(() => this.copyImage(file)));
    }));
    this.addCommand({ id: "copy-active-image", name: "Copy current image to clipboard",
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        if (!f || !IMAGE_EXT.has(f.extension.toLowerCase())) return false;
        if (!checking) this.copyImage(f);
        return true;
      } });
    this.addCommand({ id: "fix-all", name: "Copy outside images into vault (all files)",
      callback: () => { for (const f of this.app.vault.getFiles()) this.fixFile(f); } });
  }

  findLinks(text) {
    const out = [];
    for (const m of text.matchAll(MD_RE)) out.push({ full: m[0], url: m[2] });
    for (const m of text.matchAll(IMG_RE)) out.push({ full: m[0], url: m[1] });
    return out;
  }

  fsPathOf(url) {
    try { return decodeURIComponent(new URL(url).pathname); } catch { return null; }
  }

  async importFile(fsPath, sourcePath) {
    if (!this.copied.has(fsPath)) {
      this.copied.set(fsPath, (async () => {
        let data;
        try { data = await fs.promises.readFile(fsPath); } catch { return null; }
        const ext = nodePath.extname(fsPath) || ".png";
        const stamp = window.moment().format("YYYYMMDDHHmmss");
        const n = this.copied.size;
        const name = `Pasted image ${stamp}-${n}${ext}`;
        // Always: "<folder of the file being pasted into>/images/".
        const srcDir = sourcePath.includes("/") ? sourcePath.slice(0, sourcePath.lastIndexOf("/")) : "";
        const dir = normalizePath(srcDir ? `${srcDir}/images` : "images");
        let dest = normalizePath(`${dir}/${name}`);
        for (let k = 1; this.app.vault.getAbstractFileByPath(dest); k++) {
          dest = normalizePath(`${dir}/${name.slice(0, -ext.length)} ${k}${ext}`);
        }
        if (dir && !this.app.vault.getAbstractFileByPath(dir)) {
          try { await this.app.vault.createFolder(dir); } catch {}
        }
        const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        return await this.app.vault.createBinary(dest, buf);
      })());
    }
    const r = await this.copied.get(fsPath);
    if (!r) this.copied.delete(fsPath);
    return r;
  }

  // Returns [{full, repl}] for links it could localize.
  async buildReplacements(text, sourcePath) {
    const reps = [];
    for (const l of this.findLinks(text)) {
      const p = this.fsPathOf(l.url);
      if (!p) continue;
      const tf = await this.importFile(p, sourcePath);
      if (!tf) continue;
      reps.push({ full: l.full, repl: "!" + this.app.fileManager.generateMarkdownLink(tf, sourcePath) });
    }
    return reps;
  }

  async fixEditor(editor, srcFile) {
    if (!editor || !srcFile) return;
    const reps = await this.buildReplacements(editor.getValue(), srcFile.path);
    let n = 0;
    for (const r of reps) {
      const text = editor.getValue();
      const i = text.indexOf(r.full);
      if (i < 0) continue;
      editor.replaceRange(r.repl, editor.offsetToPos(i), editor.offsetToPos(i + r.full.length));
      n++;
    }
    if (n) new Notice(`Saved ${n} pasted image(s) into the vault`);
  }

  openCanvasFor(path) {
    for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
      const v = leaf.view;
      if (v && v.file && v.file.path === path && v.canvas) return v.canvas;
    }
    return null;
  }

  async fixOpenCanvases() {
    if (this.canvasBusy) return;
    this.canvasBusy = true;
    try {
      for (const leaf of this.app.workspace.getLeavesOfType("canvas")) {
        const v = leaf.view;
        if (v && v.file && v.canvas) await this.fixCanvas(v.canvas, v.file.path);
      }
    } catch (e) {
      console.error("obsidian-plus canvas", e);
    } finally {
      this.canvasBusy = false;
    }
  }

  async fixCanvas(canvas, path) {
    let n = 0;
    for (const node of canvas.nodes.values()) {
      const text = typeof node.text === "string" ? node.text : null;
      if (!text || !text.includes("file://")) continue;
      const reps = await this.buildReplacements(text, path);
      if (!reps.length) continue;
      let t = node.text;
      for (const r of reps) t = t.split(r.full).join(r.repl);
      node.setText(t);
      n += reps.length;
    }
    if (n) {
      canvas.requestSave();
      new Notice(`Saved ${n} pasted image(s) into the vault`);
    }
    return n;
  }

  async fixFile(f) {
    if (!(f instanceof TFile) || !["md", "canvas"].includes(f.extension)) return;
    if (f.extension === "canvas" && this.openCanvasFor(f.path)) return; // handled live
    if (this.busy.has(f.path)) return;
    this.busy.add(f.path);
    try {
      const text = await this.app.vault.read(f);
      if (!text.includes("file://")) return;
      const reps = await this.buildReplacements(text, f.path);
      if (!reps.length) return;
      await this.app.vault.process(f, (d) => {
        for (const r of reps) d = d.split(r.full).join(r.repl);
        return d;
      });
      new Notice(`Saved ${reps.length} outside image(s) into the vault`);
    } finally {
      this.busy.delete(f.path);
    }
  }

  // ---- Offer to delete images that became unused ----

  isDoc(f) { return f instanceof TFile && (f.extension === "md" || f.extension === "canvas"); }

  resolveImage(link, sourcePath) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(link)) return null; // URLs, file://
    let l = link;
    try { l = decodeURIComponent(link); } catch {}
    l = l.split("#")[0].split("|")[0].trim();
    const f = this.app.metadataCache.getFirstLinkpathDest(l, sourcePath);
    return f && IMAGE_EXT.has(f.extension.toLowerCase()) ? f.path : null;
  }

  imagesInText(text, sourcePath, out) {
    for (const m of text.matchAll(WIKI_EMBED_RE)) { const p = this.resolveImage(m[1], sourcePath); if (p) out.add(p); }
    for (const m of text.matchAll(MD_EMBED_RE)) { const p = this.resolveImage(m[1], sourcePath); if (p) out.add(p); }
  }

  async imagesOf(f) {
    const out = new Set();
    const text = await this.app.vault.cachedRead(f);
    if (f.extension === "canvas") {
      let data;
      try { data = JSON.parse(text || "{}"); } catch { return null; } // half-written; skip
      for (const n of data.nodes || []) {
        if (n.type === "file" && n.file) {
          const t = this.app.vault.getAbstractFileByPath(n.file);
          if (t instanceof TFile && IMAGE_EXT.has(t.extension.toLowerCase())) out.add(t.path);
        } else if (typeof n.text === "string") this.imagesInText(n.text, f.path, out);
      }
    } else this.imagesInText(text, f.path, out);
    return out;
  }

  async updateRefs(f, initial = false) {
    if (!this.isDoc(f)) return;
    const now = await this.imagesOf(f);
    if (!now) return;
    const before = this.refs.get(f.path);
    this.refs.set(f.path, now);
    if (initial || !before) return;
    const gone = [...before].filter((p) => !now.has(p));
    if (gone.length) this.queueUnused(gone);
  }

  onDeleted(f) {
    if (!this.isDoc(f)) return;
    const before = this.refs.get(f.path);
    this.refs.delete(f.path);
    if (before && before.size) this.queueUnused([...before]);
  }

  queueUnused(paths) {
    for (const p of paths) this.pending.add(p);
    window.clearTimeout(this.pendingTimer);
    this.pendingTimer = window.setTimeout(() => this.askAboutUnused(), 1500);
  }

  askAboutUnused() {
    if (this.modalOpen) return; // asked again when the open dialog closes
    const used = new Set();
    for (const set of this.refs.values()) for (const p of set) used.add(p);
    const files = [...this.pending]
      .filter((p) => !used.has(p))
      .map((p) => this.app.vault.getAbstractFileByPath(p))
      .filter((t) => t instanceof TFile);
    this.pending.clear();
    if (!files.length) return;
    this.modalOpen = true;
    new DeleteImagesModal(this.app, files, async (yes) => {
      this.modalOpen = false;
      if (yes) {
        for (const t of files) {
          if (this.app.vault.getAbstractFileByPath(t.path)) await this.app.fileManager.trashFile(t);
        }
        new Notice(`Deleted ${files.length} unused image(s)`);
      }
      if (this.pending.size) this.queueUnused([]);
    }).open();
  }

  // ---- Copy image to clipboard ----

  async toPngBlob(file) {
    const data = await this.app.vault.readBinary(file);
    const ext = file.extension.toLowerCase();
    const type = ext === "png" ? "image/png" : ext === "svg" ? "image/svg+xml" : ext === "jpg" ? "image/jpeg" : "image/" + ext;
    const src = new Blob([data], { type });
    if (type === "image/png") return src;
    const url = URL.createObjectURL(src);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth || 1024; c.height = img.naturalHeight || 1024;
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      return await new Promise((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad(new Error("PNG convert failed"))), "image/png"));
    } finally { URL.revokeObjectURL(url); }
  }

  async copyImage(file) {
    const errors = [];
    let png;
    try { png = await this.toPngBlob(file); } catch (e) { errors.push("read: " + e); }
    if (png) {
      // 1) Web clipboard in this window (no trip through Electron's main process).
      try {
        window.focus();
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        new Notice("Image copied");
        return;
      } catch (e) { errors.push("web: " + e); }
      // 2) Electron native clipboard, built from a data URL.
      try {
        const buf = new Uint8Array(await png.arrayBuffer());
        let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        const dataUrl = "data:image/png;base64," + btoa(bin);
        const { remote } = window.electron;
        remote.clipboard.writeImage(remote.nativeImage.createFromDataURL(dataUrl));
        new Notice("Image copied");
        return;
      } catch (e) { errors.push("electron: " + e); }
    }
    console.error("obsidian-plus copy image", file.path, errors);
    new Notice("Copy image failed: " + errors.join(" | "), 15000);
  }
};
