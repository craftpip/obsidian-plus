# Notes+

Notes+ is an Obsidian plugin that adds small fixes and extras. Today it makes pasted images stay put, in notes and on canvases.

Pasting from LibreOffice (and some other apps) leaves image links pointing at temporary files such as `file:///tmp/...`, which disappear after a reboot. Notes+ copies those images into your vault and fixes the links.

## Features

- **Keeps pasted images.** Images linked with `file://` are copied to an `images/` folder next to the note or canvas, and the links are rewritten. Works in notes and in canvas cards.
- **Cleans up unused images.** When you delete a note, canvas, card or image link, it shows any images no longer used in a note or canvas and asks whether to delete them. Deleted images follow your Obsidian trash setting.
- **Copy image.** Replaces the "Copy image" menu item with one that also works where the built-in one fails with "Unable to copy to your clipboard".

## Commands

- **Copy outside images into vault (all files)**
- **Copy current image to clipboard**

## Install

Desktop only. Requires Obsidian 1.4.0 or newer.

```sh
cd /path/to/your/vault/.obsidian/plugins
git clone https://github.com/craftpip/obsidian-plus.git notes-plus
```

Restart Obsidian, then turn on **Notes+** in Settings → Community plugins.

## Good to know

- On startup, and whenever a file changes, the plugin scans your notes and canvases and rewrites `file://` image links by itself. Back up your vault before the first run.
- It reads files outside your vault, but only those your notes link to as `file://` images. It makes no network requests.
- Canvas support uses undocumented Obsidian APIs, so an Obsidian update could break it.

## Development

Plain JavaScript with no build step: edit `main.js` and reload Obsidian.

## License

[MIT](LICENSE)
