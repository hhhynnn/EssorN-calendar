# EssorN Calendar

EssorN Calendar puts a daily task timeline in Obsidian’s right sidebar. It reads timed Markdown checkboxes from your vault. New tasks go into your daily notes, where you can also edit them by hand.

## Get started

1. Open **EssorN Calendar** from the ribbon, or run **EssorN Calendar: Open timeline**.
2. Drag over an empty time range to create a task. You can also use the **+** button.
3. Use the arrow buttons to browse dates and the sliders button to set visible hours. Save a range as your usual hours to recall it later.

| Gesture | Action |
| --- | --- |
| Click a task | Toggle completion |
| Double-click a task | Edit its description, tags, dates, or status |
| Command or Ctrl + double-click | Open the source note at the task |
| Drag across empty time | Create a task in the daily note |
| Command or Ctrl + drag | Move a task |
| Hold Alt, pause briefly, then drag | Move a task |
| Drag the top or bottom edge | Adjust the task’s start or end |
| Right-click a task | Edit, open the note, set status, or delete |

With a card focused, press Enter to edit, Space to toggle completion, or Delete to remove the task after confirmation. In the task editor, press Command+Enter, Ctrl+Enter, or Alt+Enter to save. On a touch screen, use **+** to add a task and long-press a card to open its menu.

## Daily notes

For new tasks, the plugin uses the folder, filename format, and template configured in Obsidian’s Daily Notes core plugin. It creates the note if needed. The **Daily note task section** setting can point to a heading such as `## Agenda` or to an existing Markdown comment marker. Leave it blank to append tasks. Previously written tasks stay in their source notes when you edit or move them.

An example timed task looks like this:

```markdown
- [ ] Sketch homepage #design ➕ 2026-12-16 🛫 2026-12-16 09:30 📅 2026-12-16 10:15
```

The timeline also reads Dataview-style `[start:: 2026-12-16 09:30]` and `[due:: 2026-12-16 10:15]` fields. It preserves Markdown links, block IDs, and existing recurrence rules. Completing a recurring task in the timeline adds the next occurrence in its source note for common rules such as `every day`, `every weekday`, `every 2 weeks`, `every week on Monday, Wednesday`, and `every month`. Other recurrence rules stay in the note as Markdown metadata.

Task processing stays inside the open vault. The plugin works offline and has no account requirement.

## Manual installation

Download `main.js`, `manifest.json`, and `styles.css` from one GitHub release. Put them in `.obsidian/plugins/essorn-calendar/` inside the vault where you want the plugin, then enable it under **Settings → Community plugins**.

## Build

Use Node.js 22.18 or newer.

```sh
npm ci
npm run verify
```

The installable files are in `dist/`.

## License

[MIT](LICENSE). EssorN Calendar has its own source, styles, and assets. The earlier calendar workflow inspired the pointer shortcuts and Markdown compatibility.
