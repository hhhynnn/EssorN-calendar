# EssorN Calendar

EssorN Calendar puts a daily task timeline and a month calendar in Obsidian’s right sidebar. It reads timed Markdown checkboxes from your vault. New tasks go into your daily notes, where you can also edit them by hand.

## Get started

1. Click **EssorN Calendar** in the left ribbon to open **Month** and **Timeline** as separate tabs in the right sidebar. Click the calendar or clock icon at the top to switch. If you close either tab, click the ribbon icon again to restore any missing tabs. You can also run **EssorN Calendar: Open month calendar** or **EssorN Calendar: Open timeline** individually.
2. Hover over open time and click its 15-minute preview. Drag to select a longer range, or run **EssorN Calendar: Add a timeline task**.
3. Use the arrow buttons to browse dates and the gear beside the progress count to set visible hours. Saving a custom range updates the **Usual** preset. Choosing **All day** keeps the previous **Usual** preset available.
4. In **Month**, click a date to open its daily note, or click a week number to open its weekly note. If the note is missing, choose **Create** to create and open it. Opening a daily note also selects that date in **Timeline**.

In **Month**, Command-click on macOS or Ctrl-click elsewhere opens the note in a split pane. Hold the same key while hovering for Obsidian’s Page preview. Right-click a date or week with an existing note for its file menu. Solid dots follow the Calendar plugin’s words-per-dot setting when available. A hollow dot mirrors the `- [ ]` and `* [ ]` markers in the journal. Use **EssorN Calendar: Open this week’s note** from the command palette to open the current weekly note, or **EssorN Calendar: Reveal the active note in the month calendar** to locate the open journal.

| Gesture | Action |
| --- | --- |
| Click a task | Toggle completion |
| Double-click a task | Edit its description, tags, dates, or status |
| Command + double-click on macOS, or Alt/Ctrl + double-click on Windows and Linux | Open the source note at the task, reusing its open tab when possible |
| Click an open time slot | Start a task in that 15-minute range |
| Drag from the grid or a card | Select a range and start a task |
| Hold a task card and release | Start a task at that time |
| Command or Ctrl + click | Add or remove a task from the selection |
| Drag from the time labels on the left | Select every task the rectangle touches |
| Command or Ctrl + drag a selected task | Move the selection together |
| Command or Ctrl + drag an unselected task | Move that task |
| Hold Alt, pause briefly, then drag | Move a task |
| Drag the top or bottom edge | Adjust the task’s start or end |
| Hold Alt after starting an edge drag | Resize in five-minute steps |
| Right-click a task | Move, edit, create a linked task note, complete, cancel, or delete |
| Command or Ctrl + right-click | Toggle timeline labels and use quick status or due-date actions |

Tasks with a date-only deadline and timed spans of 24 hours or more count toward the daily progress ring. Click **All day** next to the progress ring to show these tasks above the grid. Click the same button to collapse the list. Each new day starts collapsed. Click an all-day task to open its source note or right-click to edit it. Drag it onto the grid to assign a time to a date-only deadline or shift an existing timed span.

The task-note actions create a Markdown note in `Tasks` and link it from the task. If the task already links to an existing note, the action opens it.

With a card focused, press Enter to edit, Space to toggle completion, or Delete to remove the task after confirmation. In the task editor, press Command+Enter, Ctrl+Enter, or Alt+Enter to save. On a touch screen, tap an open time slot to add a task or long-press a card to open its menu.

Press Escape before releasing the mouse to cancel the current drag.
When moving with Command or Ctrl, releasing the mouse or key applies the last preview. Moving outside the grid clears the preview. When moving with Alt, you can release Alt after the card enters move mode. The mouse position on release determines the destination, with drops accepted inside the grid.

To move a task from its menu, choose **Move task** and click its new start time. Press Escape to leave it in place.

Choose one task label or click it again to clear it. Choose **Custom** to type a label in the same row. Press Enter to finish editing the label. To rename a custom label on the task, click it and edit the text. Set reusable labels and colors in **Timeline labels**. Each line takes a tag followed by a color, such as `#task #557FBA`.

The editor displays start, end, completion and cancellation dates. New tasks omit creation and scheduled dates. Editing a task preserves these fields if they already exist. Notes with multiple tags keep their original tags until you change the task label.

## All tasks in Month

Below the month calendar, **All tasks** lists open Markdown tasks across the vault, including tasks without the timeline prefix. The collapsible groups are **Overdue**, **Today**, **Later**, and **No date**. They use the deadline, falling back to the scheduled date and then the start date. Browsing other months leaves these groups relative to today.

Click the title to type in place. Enter inserts a line break. Press Command+Enter on macOS or Ctrl+Enter elsewhere, or click away to write the task to the note. Escape discards the edit. Additional lines use Markdown hard breaks and list indentation so the text stays under one checkbox.

Click a checkbox to complete a task in its source note. Click the date, time, or calendar icon at the right of the row to choose or clear a date. Selecting a day preserves the existing time. Hold Command on macOS or Ctrl elsewhere to underline the title under the pointer, then click it to open the task’s original line. Right-click for the full task menu.

Right-click the **All tasks** heading and choose **Add task**. The date defaults to today and determines which daily note receives it. Clear the date to put an undated task in today’s note. If the daily note is missing, confirm creation to use your configured template.

## Daily notes

Opening a daily note from the month calendar and creating a task in the timeline use the same folder, filename format, and template. The plugin uses Periodic Notes' daily settings when enabled there, or the Daily Notes core plugin settings otherwise. The **Daily note task section** setting can point to a heading such as `## Agenda` or to an existing Markdown comment marker. Leave it blank to append tasks. Previously written tasks stay in their source notes when you edit or move them.

**Timeline task prefix** limits the timeline to checkboxes that begin with that text. A new timeline task gets the same prefix in Markdown. You can also choose whether the prefix appears on the cards. EssorN imports these choices from Wunderland Calendar if you haven't saved a prefix setting. Clear the prefix to show every scheduled task.

Daily templates support `{{title}}`, `{{date}}`, `{{time}}`, `{{yesterday}}`, and `{{tomorrow}}`. Formatted and relative dates such as `{{date+1d:YYYY-MM-DD}}` use the day selected in the calendar. Templater expressions run when Templater is enabled with **Trigger Templater on new file creation**.

By default, weekly notes use the settings from Periodic Notes or Calendar when available. Without either configuration, Month uses one Markdown file per ISO week in your daily note folder, such as `2026-W53.md`.
Enable **Configure weekly notes in EssorN Calendar** in the plugin settings to set the folder, filename format, template, and week-number visibility directly. The first time you enable it, the fields start with the settings Month is currently using.
In **Month calendar** settings, save your own words-per-dot threshold, first weekday, and display language. Inherited fields use the existing Calendar settings when available. Set the word threshold to 0 to hide solid dots. The first weekday and language also apply to localized week numbering in filenames and weekly templates. Moment’s ISO week tokens (`GGGG` and `W` or `WW`) retain ISO numbering.

Weekly templates support Calendar’s weekday fields such as `{{monday:YYYY-MM-DD}}` and relative fields such as `{{date+1w:gggg-[W]ww}}`. The date and time fields use the selected week’s first day and the current clock time. With no explicit format, `{{title}}`, `{{date}}`, and `{{time}}` use the weekly filename format, including any folder segments in that format. Use `{{time:HH:mm}}` for the clock time alone.

New daily and weekly notes inherit collapsed sections saved in their templates when Obsidian provides fold state.

If the configured file is missing and there is exactly one matching filename below its folder, the sidebar opens that archived note. The timeline writes to that same file when adding a task for the date.

An example timed task looks like this:

```markdown
- [ ] Sketch homepage #design 🛫 2026-12-16 09:30 📅 2026-12-16 10:15
```

The timeline also reads Dataview-style `[start:: 2026-12-16 09:30]` and `[due:: 2026-12-16 10:15]` fields. It preserves Markdown links, block IDs, and existing recurrence rules. Completing a recurring task in the timeline adds the next occurrence in its source note for common rules such as `every day`, `every weekend`, `every week on Monday, Wednesday`, and `every month on the last`. The task editor lets you choose a frequency, interval, weekdays or day of the month, and whether to advance from completion. Other recurrence rules stay in the note as Markdown metadata.

Task processing stays inside the open vault. The plugin works offline and has no account requirement.

Cancelled tasks remain in their Markdown notes and are excluded from the timeline and month totals.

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
