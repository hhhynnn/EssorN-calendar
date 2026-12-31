# EssorN Calendar

EssorN Calendar shows **Week view**, **Month view** and **All-day timeline** in one workspace tab. A Pomodoro timer, a daily task timeline and a smaller month calendar live in Obsidian’s right sidebar. The plugin reads Markdown checkboxes from your vault. New tasks go into your daily notes, where you can also edit them by hand.

[Simplified Chinese](README.zh-CN.md) · [Download](https://github.com/hhhynnn/EssorN-calendar/releases/latest) · [Community directory](https://community.obsidian.md/plugins/essorn-calendar) · [Release notes](docs/releases/1.7.4.md) · [Installation](#get-started) · [Week](#week-view) · [Month](#month-view) · [All-day timeline](#all-day-timeline) · [Sidebar](#timeline-gestures) · [Editor](#task-editor)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/hhhynnn/EssorN-calendar/main/docs/screenshots/week-dark.png">
  <img src="docs/screenshots/week.png" alt="Week view with multiday events and three simultaneous tasks side by side on Tuesday and Wednesday">
</picture>

*These screenshots show a fictional community book festival in the Chinese interface. The five-day preparation task has a Tuesday subtask scheduled for 14:00–15:00.*

## Fixes in 1.7.4

- Updated drag previews, keyboard handling and local focus record validation.

## Fixes in 1.7.2

- When a timeline card shows subtask progress, the duration and trailing icons stay next to the progress indicator.

## Fixes in 1.7.1

- Subtask cards use the parent task’s label color when available. Hovering still shows the subtask’s own label.
- When horizontal scrolling changes the row order, each task name, label and date bar moves together. Label lanes also animate row changes and follow reversals from the current position.

## What's new in 1.7.0

- **[Adjust a time](#task-editor)** directly on today's timeline. New slots start at the next quarter hour and last 30 minutes. Click the date above the timeline to change days while keeping the time.
- **[Rename a subtask](#subtasks-in-the-original-note)** by typing over the gray hint when its title matches the parent's. Press `Tab` to insert the original title and continue typing.
- **[Resize all-day tasks](#week-view)** in Week and Month views. Red stripes warn you when a shorter date range would exclude a scheduled subtask.
- **[Extend a schedule](#subtasks-in-the-original-note)** by moving a subtask beyond its parent's dates. Undo the move and the extension together with `Cmd/Ctrl + Z`.

**Migrating from Periodic Notes?** Check the folders, filename formats and template paths in [Journal templates](#journal-templates). EssorN Calendar no longer reads the Periodic Notes configuration file. [Full release notes](docs/releases/1.7.0.md).

## Get started

In Obsidian 1.13.0 or later, open **Settings → Community plugins → Browse**, search for [EssorN Calendar](https://community.obsidian.md/plugins/essorn-calendar), then install and enable it. To upgrade, check for updates in Community plugins. [Manual installation](#manual-installation) is also available.

1. Click **EssorN Calendar** in the left ribbon to open **Month**, **Timeline** and **Pomodoro** in the right sidebar and **Week view** in a main tab. Switch between **Week view**, **Month view** and **All-day timeline** at the top right. Click the ribbon again to close the main calendar tab and return to the previous tab. All three sidebar views stay open. If you switch to another tab first, the ribbon brings the existing calendar tab forward.
2. Hover over open time and click its 15-minute preview. Drag to select a longer range, or run **EssorN Calendar: Add a timeline task**. Start typing the task name as soon as the dialog opens.
3. Use the arrow buttons to browse dates and the gear beside the progress count to set visible hours. Saving a custom range updates the **Usual** preset. Choosing **All day** keeps the previous **Usual** preset available.
4. In the sidebar calendar, click a date, week number, month or year to open the corresponding note. If the note is missing, choose **Create** to create and open it. Opening a daily note also selects that date in **Timeline**.

In **Month**, Command-click on macOS or Ctrl-click elsewhere opens the note in a split pane. Hold the same key while hovering for Obsidian’s Page preview. Right-click a date, week number, month or year with an existing note for its file menu. Solid dots follow the Calendar plugin’s words-per-dot setting when available. A hollow dot mirrors the `- [ ]` and `* [ ]` markers in the journal. Use **EssorN Calendar: Open this week’s note** from the command palette to open the current weekly note, or **EssorN Calendar: Reveal the active note in the month calendar** to locate the open journal.

## The Space menu

Type `- [ ] Discuss the book club` in a note or press `Enter` at the end of a checklist item to start another one. Press Space after the title to see **Time** and **Label** beside the cursor.

<img src="docs/screenshots/note-space-menu.png" width="484" alt="The Space menu in a Markdown checklist with the colored label submenu open. The preceding task has a label and a 10:00–10:30 time range.">

- **Click Time** to open the calendar’s time picker. It uses the task’s existing date, the daily note’s date, or today in other notes. Check the other tasks, drag the block, enter start and end times, pick a duration or choose **All day**. Click the date at the top to change it.
- **Hover over Label** to open the color list. Click a label to apply it or click the current one to remove it. Choose **Custom label**, type a name and press `Enter` to save it. Other ordinary tags stay in the note.
- **Keep typing** to dismiss the menu and keep the space. Use `↑` and `↓` to select, `→` to open labels, `←` to return, `Enter` to confirm and `Esc` to back out. With no option highlighted, Enter continues the checklist.

Live Preview and Reading view show a short time range and linked document names. In Live Preview, click the time to reschedule. Source mode shows the full Markdown fields.

## Schedule tasks and undo

Open **Schedule tasks** in the calendar toolbar. Search by task name, label or note path. The panel groups unscheduled subtasks under their parents and lists tasks with **No date** separately. Week view also shows **Date only** tasks within the visible range. Drag one onto an hour to give it a time.

Drag onto a date or time and check the preview before releasing. Week view and the sidebar timeline preview the new position, including overlaps with other tasks. Press `Esc` before dropping to cancel.

In Week view, Month view, the all-day timeline and the sidebar timeline, use `Cmd/Ctrl+Z` to undo a move and `Cmd/Ctrl+Y` or `Cmd/Ctrl+Shift+Z` to redo it. Watch the cards move back into place. A group move takes one undo. Text fields and the note editor keep their native undo behavior.

## All-day timeline

![Label lanes with overlapping preparation tasks](docs/screenshots/lanes.png)

Choose **All-day timeline** in the main calendar or run **Open all-day timeline**. The view uses the same all-day tasks as Week view. A date-only deadline occupies its entire last day. Timed spans of at least 24 hours keep their exact times. Individual time allocations do not add extra rows.

- **List** pins the task names on the left. Choose multi-day first, start date or due date to sort them.
- **Label lanes** groups tasks by label and stacks overlapping bars. Click a label to fold or expand it. Folded labels keep the height of a single task row.
- In Chinese, both layouts use the same green day-off and red workday badges as Week and Month views. Today keeps its blue highlight. Hover over a date to see the full lunar date, holidays and make-up workdays.
- Pinch or use Ctrl + scroll over the dates to change the width of a day around the pointer. Each day is at least 60 px wide. Double-click the date header to restore the default width. The vault remembers the layout and day width. Drag the date header, scroll horizontally or use the arrow keys to browse.
- Click a task once to complete or reopen it. Double-click to edit. Press Space to toggle or Enter to edit a focused task.
- Drag a task horizontally with the left mouse button, with or without Alt, to move its dates and allocated time blocks together in the original note. Drag an edge to adjust that endpoint. Escape cancels a drag.
- Click empty space to start a single-day task or drag across dates to create a multi-day task. Starting inside a label lane preselects that label.

In **Label lanes**, the chevron and task rows move together. Click again during the animation to reverse it. The header control folds or expands all visible labels. The system’s reduced motion preference skips the animation.

![List layout with names, labels and date spans](docs/screenshots/list.png)

## Month view

![December with timed tasks and all-day bars spanning week boundaries](docs/screenshots/month.png)

Use **Open month view** or **Open week view** in the command palette to select a view in the same tab. The **Open month calendar** command still opens the sidebar calendar. All three workspace views share task status and category filters. Returning to the week restores its scroll position and keeps the selected date in view.

Choosing **All tasks**, **Incomplete**, or **Completed** closes the filter menu immediately. To combine filters, choose **Category** first. All categories, including **Uncategorized**, start selected. Tick any combination or hover over a row and choose **Only** to start with just that category. Results update immediately and the menu stays open. When searching, **Select all** affects only the matching categories. Counts reflect the visible dates and selected task status. A task spanning multiple dates counts once. The all-day timeline counts only all-day bars.

<img src="docs/screenshots/filter.png" width="453" alt="Three selected categories with counts and the Only shortcut">

Click the arrows beside the month or press **Left** or **Right** to change months. Scrolling and trackpad swipes leave the month in place. With the day list open, the arrow keys step between days. While editing a task they move the text cursor.

In Chinese, the date header shows the lunar day or a festival or solar term. Hover over it for the full lunar date. The green and red badges mark days off and make-up workdays in the bundled mainland China holiday schedule. Unlisted dates have no badge. The plugin uses [lunar-typescript](https://github.com/6tail/lunar-typescript) offline.

Each day shows all-day bars and as many appointments as fit. A multi-day task continues on the next week’s row and counts once per day, even if it also has a time slot. Incomplete appointments appear first.

Click a single-day task or a multi-day bar to edit it directly. Click a date header or **+ N more** to open the day list. To close it, click empty space in the month grid, click either control for the same day again, or press Escape. Clicking empty space when the list is closed does nothing. Use the list tabs to filter that day, its arrows to step between days, or **View week** to see that date on the timeline.

![Day list grouped by time of day and completion status](docs/screenshots/day.png)

Click a title in the list to edit it. Enter inserts a line break. Press Command+S or Ctrl+S to save and continue typing. Click away or press Command+Enter or Ctrl+Enter to save and finish editing. Escape discards changes since the last save and a second Escape closes the list. Click the time or all-day label to change the schedule. Only the checkbox toggles completion on click. Right-click a task for more actions.

Choose **New all-day task** in the list to create a task for that day. Drag across dates in either direction to create a task spanning the whole selection.

Hover over an all-day bar and drag its left or right edge to adjust the start or end date. For tasks spanning multiple weeks, use the first or last segment. Date-only tasks can shrink to one day. Bars with explicit times keep their times and at least 24 hours of duration.

If shortening a bar would exclude scheduled subtasks, a red striped area shows how many would fall outside the new range. Drag back into range and release to save. Releasing with a conflict or pressing Escape restores the original dates.

## Week view

**Light mode**

![Week view with multi-day tasks above the hourly schedule](docs/screenshots/week.png)

**Dark mode**

![The same week in dark mode with color-coded tasks and daily progress rings](docs/screenshots/week-dark.png)

Drag the date header, swipe horizontally, or hold Shift while scrolling. Press **Left** or **Right** to move one day at a time. The upper left shows the visible month or months, including both years when the dates cross New Year. Each column shows the date on the left, the weekday in the center and a completion ring on the right. In Chinese, the header also shows the same lunar dates, festivals, solar terms and holiday and workday badges as Month view.

When today leaves the visible range, **Return to today** appears on the edge pointing toward it. Click to scroll back to today. Each day is at least 180 px wide, with up to seven consecutive days visible. The visible hours follow the sidebar timeline. The current time appears as a red line in today's column and a faint guide across the other days.

Week view and the sidebar timeline share the same task colors. The default labels use blue for tasks, purple for meetings, teal for study and orange for daily activities. Unlabeled tasks use blue. Custom label colors apply to both views. Completed tasks fade and show a check mark where space permits. Hover over a day to reveal half-hour guides, or hover over a completed task to read it at full contrast.

### Overlapping tasks

Week view places overlapping tasks side by side within the same day. The top and bottom of each card line up with its own start and end times. Double-click a date header to give that day two or three columns of space. Other days keep their width. Double-click the same header again or press **Esc** to restore the full week.

![Wednesday expanded to show three simultaneous morning tasks and two partially overlapping afternoon tasks](docs/screenshots/week-overlap.png)

On **Wednesday, December 23**, the 08:45 registration task fills the column. Three activities run from 10:00 to 11:30 and share the row equally. In the afternoon, the book list check runs from 13:45 to 15:00 and print pickup runs from 14:30 to 16:00. Their cards overlap vertically for just 30 minutes.

### Navigation and scheduling

**Escape** dismisses the current calendar overlay or cancels the active gesture. With nothing left to dismiss, the calendar tab stays in front, including when a calendar sidebar has focus. Use the tab’s close button or the ribbon to close it.

Pinch on a trackpad or hold **Ctrl** and scroll to zoom the week around the pointer. Zoom all the way out to fit the displayed hours exactly in the space below the all-day rows. This setting follows changes to the pane and the all-day area. Double-click the time scale on the left to restore automatic sizing.

Drag the bottom edge of the all-day area to choose how many rows to show. It uses up to 30% of the pane. Scroll inside it to see additional tasks. Double-click the divider to restore automatic sizing. The vault remembers both the row limit and the zoom level.

Hover over an empty time slot to preview the next 15-minute block. Click or drag within a day to create a timed task. Drag across columns in either direction to create one all-day task covering both endpoints. A horizontal ruler stays at the time you pressed and shows the selected dates and day count. Drag back into the original column to resume time selection.

You can also click or drag in the shaded all-day section to create a single-day or multi-day task. The task is saved in the first day's note with dates only. Double-click a bar to edit it. Collapsing the section keeps the first row available.

Drag either end of an all-day bar to change its start or end date. The progress ring stays visible on tasks with subtasks. Red stripes mark dates where scheduled subtasks would fall outside the new range. Drag back into range and release to save. Releasing with a conflict or pressing `Esc` restores the original dates.

Drag the top or bottom grip of a timed task to snap that edge to the nearest hour or half-hour line. As you resize, overlapping tasks move into columns to preview the layout you’ll get on release. Press Alt after you start resizing to switch to five-minute steps. Hold Alt and drag the body of the card to move it. Drag horizontally to keep the exact times on another day, or diagonally to change the time as well. Drop on the all-day row to turn the task into an all-day task for that date.

Drag a left or right grip across columns to preview an all-day span. Without releasing the mouse, turn upward to extend the original task's start or downward to extend its end. You can do this even in a neighboring column while the original day is visible. Drag horizontally again to bring back the date ruler. Only the final preview is saved when you release.

Drag an all-day bar past either end of its date range. A dashed segment marks the extra days, and the toolbar shows the original and proposed dates. Drop in the **all-day row** to extend that end only. Drop on the **hour grid** to add a timed subtask as well. Overlapping blocks preview side by side. Moving an existing subtask past either end also extends its parent. Other subtasks keep their dates and times.

Drag back inside the original range to discard the extension, or press `Esc` to cancel the drag. Press `Cmd/Ctrl + Z` once to undo the date and time changes together, or `Cmd/Ctrl + Y` to redo them.

A legacy time block can move to any day without another allocation for that task. Drag it back to the all-day row to remove just that allocation. Other days and the original dates stay unchanged.

Press and hold **Return to today** to drag it vertically, including onto the date header. The calendar remembers its position in this vault.

## Timeline gestures

<img src="docs/screenshots/batch.png" width="806" alt="Three side-by-side tasks selected in the 13:00 row with the batch action menu open">

Each card in a shared row can be selected independently. To move all three activities from 13:00–13:45 to 13:30–14:15, select them together and drag any one of the selected cards down by 30 minutes.

| Gesture | Action |
| --- | --- |
| Click a task | Toggle completion |
| Double-click a task | Edit its description, tags, dates, or status |
| Command + double-click on macOS, or Alt/Ctrl + double-click on Windows and Linux | Open the source note at the task, reusing its open tab when possible |
| Click an open time slot | Clear the current selection. With nothing selected, start a task in that 15-minute range |
| Drag from open time or an unselected card | Select a range and start a task |
| Hold an unselected card or open time and release | Start a task at that time |
| Alt, Command or Ctrl + click | Add or remove a task from the selection |
| Alt + drag from empty space, or drag from the time labels on the left | Select every task the rectangle touches. Press Escape before releasing to restore the previous selection |
| Drag a selected task | Move the selection together, keeping the gaps between tasks. You can release Alt before or during the drag |
| Command or Ctrl + drag an unselected task | Move that task |
| Hold Alt, pause briefly, then drag an unselected task | Move that task |
| Drag the top or bottom edge | Preview the new time and the columns for overlapping tasks. Release to save |
| Hold Alt after starting an edge drag | Resize in five-minute steps |
| Right-click a task | Complete or undo completion, edit, or choose **Delete task** |
| Right-click a legacy time block | **Cancel subtask** removes only that block. **Delete main task** removes the task and all its blocks after confirmation |
| Right-click several selected cards | Complete or undo completion for the selection. Selecting only time blocks offers both removal choices. In a mixed selection, **Delete task** removes selected tasks and only the selected blocks of other tasks |
| Command or Ctrl + right-click in the sidebar | Open additional tools for moving tasks, linked notes, labels, status and due dates |

Tasks with a date-only deadline and timed spans of 24 hours or more count toward the daily progress ring. The sidebar keeps at least one all-day row visible. Scroll inside the list for more tasks. Drag a row to reorder it, click to toggle completion, double-click to edit, or Alt-double-click to open the note.

Use the gear to choose which all-day tasks appear. The first level shows pending work. The default middle level also shows open parents whose scheduled subtasks for this day are complete. The last level includes completed all-day tasks. The time grid and daily progress stay unchanged.

Drag the divider below the list for continuous resizing. Release to snap to whole rows, press `Esc` to cancel, or double-click to restore the two-row default. The list can use up to 30% of the sidebar height. Week view remembers its height separately.

### Subtasks in the original note

When a subtask’s title exactly matches its parent’s, the editor shows it as a gray placeholder, including in older notes. Type a new name directly or press `Tab` to insert the parent’s title and continue typing at the end. Press `Tab` again to move focus. Leaving the field blank keeps the original name.

Drag an all-day task onto the week or day grid to schedule a subtask. Each drop creates a separate checkbox below the all-day parent, including multiple drops on the same day. A task in the December 20 journal keeps its children there even when scheduled for December 22. A subtask can also contain an unscheduled checklist. Scheduling an item in that checklist promotes the subtask to an independent all-day parent in the same note. Its former siblings stay under their original parent.

```markdown
- [ ] Prepare release 🛫 2026-12-20 📅 2026-12-24 %%ecn-tree%%
    - [ ] Verify build 🛫 2026-12-22 09:00 📅 2026-12-22 09:30
```

- A ring on the right of a calendar card shows the share of subtasks completed. Hover to see the description, completion count and checklist. Completed items are checked and crossed out. Open items without dates show “Unscheduled”. Hover over a subtask to see its parent.
- Click the progress ring to add, rename, check off or schedule children. Press Enter to add multiple subtasks. Saving includes the last subtask even if you haven’t pressed Enter. Clicking blank space inside the card leaves the draft open.
- Drag the handle on the right to reorder children or drop one on the week or day grid to schedule it. Click a name to edit it. The handle changes to a red trash icon. You can undo removal before saving.
- Double-click a scheduled child to edit its name, date or time or delete just that child. Expand the popover to access labels and recurrence settings.
- Month view groups the family into one bar. Daily progress counts scheduled children once and omits their parent on those days.
- Finishing the last active child completes the parent. Reopening any child reopens the parent. Checking a parent completes all its children. Reopening it preserves past completions and reopens today's, future and unscheduled children.
- Moving the parent shifts the group together. Deleting it leaves independent tasks. Ordinary nested checklists without the marker remain independent.
- Legacy `%%ecn-slot …%%` blocks remain readable. Adding a new time block, editing a legacy block in the popover or saving changes to the child list converts the old blocks in that note, preserving their dates, times and checks.

The task-note actions create a Markdown note in `Tasks` and link it from the task. If the task already links to an existing note, the action opens it.

**Confirm before deleting a task** is on by default. Select **Don’t ask again** in the confirmation dialog to turn it off after successfully deleting a single task. To restore the prompt, turn on **Settings → EssorN Calendar → Confirm before deleting a task**. Deleting a parent with subtasks or legacy time blocks and deleting multiple tasks always require confirmation.

With a card focused, press Enter to edit, Space to toggle completion, or Delete to remove the task. On a touch screen, tap an open time slot to add a task or long-press a card to open its menu.

Press Command+S on macOS or Ctrl+S on Windows to save a task or subtask and keep editing. Press Command+Enter or Ctrl+Enter, or click **Save**, to save and close. The full editor also supports Alt+Enter.

Clicking outside keeps the card open. If you have unsaved edits, including changes made since your last save, you can choose **Save**, **Don’t save**, or **Keep editing**. In the confirmation dialog, Command+S or Ctrl+S saves and returns to editing. Command+Enter or Ctrl+Enter saves and closes the card.

Open time still shows the 15-minute preview while tasks are selected. A short click there clears the selection. Hold or drag to create a task.

Press Escape before releasing the mouse to cancel the current drag.
When moving with Command or Ctrl, releasing the mouse or key applies the last preview. Moving outside the grid clears the preview. When moving with Alt, you can release Alt after the card enters move mode. The mouse position on release determines the destination, with drops accepted inside the grid.

To move a sidebar task from the extended menu, hold Command or Ctrl and right-click the card, choose **Move task** and click its new start time. Press Escape to leave it in place.

## Pomodoro and focus history

<img src="docs/screenshots/focus-records.png" width="430" alt="Daily note with a 25-minute focus session, an early finish and a session that ran 3 minutes 20 seconds over. Linked tasks appear on a second line.">

Click the calendar ribbon button to restore all three sidebar tabs or run **Open Pomodoro**. Right-click a single task and choose **Link to Pomodoro**. Check the title, then start the timer. End your current focus session before switching tasks. The × beside the title clears the link. Timing a task leaves its schedule and checkbox untouched.

Click the daily totals to browse previous weeks, select a date or open its daily note. Active time includes overtime and partial sessions and excludes pauses and breaks. Time splits at local midnight. Each completed session counts once on the day the countdown reaches zero.

Use the gear in the top right to choose an alarm sound, adjust its volume and duration, or show and hide focus totals. Set the volume or duration to zero to mute the alarm.

The timer follows Obsidian’s light or dark theme. The footer shows `Shift + ←` and `Shift + →` to switch modes. Space still controls the timer while the panel has focus.

The timer uses the calendar’s daily note settings and template. It creates a missing note when saving and adds a plain list under **Focus sessions**. If the section is missing, the timer creates it at the end of the note. Totals come from the three Markdown fields. Duration includes overtime. Only completed sessions count toward the daily session count. The timer merges active and pending records by ID and retries failed writes from local storage.

Live Preview and Reading view show the time range, duration and any overtime, early finish or midnight split. A linked task appears on a second line. In Live Preview, click a session to edit its Markdown and move the cursor away to return to the compact view. Rounding applies only to the display. Totals retain millisecond precision.

Keep each entry on one line, for example `- 10:39:22–10:39:25 · No task [Duration:: 3.36s] [Overtime:: 2.36s] [Status:: Completed] %%Focus#01%%`. You can change the field order, spacing and values. Valid statuses are Completed, Ended early, Continued and Overtime. Keep numbers unique within each day. History flags invalid or repeated entries and counts only the first valid entry for each number. Older encoded records remain readable.

If you have EssorN Pomodoro installed, finish your current session and disable the standalone plugin to keep one ribbon button. On first load the integrated timer imports preferences and durations. Undated lifetime totals stay in the original local storage.

## Task editor

<img src="docs/screenshots/editor.png" width="510" alt="The book festival task with four subtasks and a red delete button beside the active title">

When creating or editing a task, click the space below the title or press Enter in the title to write a description. Press Enter in the description for a new line, or Backspace in an empty description to return to the end of the title. Long titles wrap on screen but stay on one line in Markdown.

When you paste multiple lines into the title, the first line goes into the title and the rest go before any existing description. The note preserves the description’s indentation and line breaks.

In a Markdown note, press `Shift + Enter` on a task or description line to insert an indented `// ` prefix. You can also type `// ` two spaces under a checkbox. Prefix each line and use `//` alone for a blank line. Live Preview and Reading view show the description in smaller, muted italics and align wrapped text with the first word. The task editor shows only the description text.

Start a line with `- [ ] ` to create a subtask, or paste a checklist. Press Enter to move to the next subtask or add one at the end. Unscheduled items leave the original time intact. Scheduling the first item turns its parent into an all-day task. Removing the last item leaves the description in place.

The card shows the task name and schedule above the subtask list. Saved labels are always visible when creating or editing a task. Choose one label, or click the selected label again to clear it. Choose **Custom** to enter a name in the same row. Enter or moving focus saves the label to the picker, assigns a preset color, and selects it. Escape cancels the input. A matching name or alias reuses the existing label. Hover or focus any saved label to reveal **×**. You can undo removal.

To remove all labels, including presets, choose **Clear all** in **Label settings** and save. If tasks use any of the labels, the dialog shows the task count and asks for confirmation. Pressing `⌘ S` or `Ctrl S` in label settings saves only the labels.

Open **Edit labels** in the task editor. **Label settings** is also available from the sidebar’s extended menu, plugin settings, or the command palette. Add or rename labels, or choose one of 12 colors. The preview shows incomplete, hovered and completed cards in both themes. **All colors** compares the palettes and shows a sample week. Existing custom colors stay available until replaced. Saving applies label changes across views without submitting the task. Renaming retains earlier names as aliases for existing notes. Removing a label leaves the Markdown intact.

<img src="docs/screenshots/labels.png" width="796" alt="Label color settings with previews for three task states">

Select the date on the card. Click a single day or drag across days in either direction to select an inclusive all-day range. The picker stays open so you can drag either end to resize, drag the middle to shift the whole range, or start a new range outside it. Clicking a day adjusts the nearer end. Choose **Confirm** or press Enter to apply the dates to the card. Choose **Cancel** or press Escape to discard the changes.

<img src="docs/screenshots/dates.png" width="320" alt="Selecting a five-day range">
<img src="docs/screenshots/time.png" width="340" alt="Choosing a 45-minute reading slot among existing appointments">

Click the **×** beside a time range to keep the dates and make the task all-day. Save the task to apply the change.

Time editing is disabled for multi-day tasks. Return to one day and click the time or **All day** to open the picker. The time button beside each subtask follows the same rules. Timed tasks for today open directly on the timeline. For other dates or tasks without a time, pick a date first. Click the calendar icon, date or weekday above the timeline to choose another date while keeping the time range you just adjusted. Other tasks in the lane stay fixed. Save writes the task to the note. Task status, completion, cancellation, creation and scheduled fields are preserved. Use the calendar controls to complete a task or undo completion. Multiple existing tags remain untouched until you change the task label.

### Checking tasks in notes

Check a task in Live Preview or Reading view to add today's completion date (for example, `✅ 2026-12-24`). Uncheck it to remove the date. The editor's **Toggle checklist status** command also works. EssorN Calendar reads existing `🛫`, `📅`, `✅` and `🔁` markers directly. No Tasks plugin or note conversion is required.

Completing a scheduled recurring task adds its next occurrence to the same note. Unchecking keeps that new occurrence. To undo both changes together in the editor, press `⌘ Z` or `Ctrl Z`.

### Recurring tasks

<img src="docs/screenshots/repeat.png" width="410" alt="Weekly repeat rule with its next occurrence">

**Repeat** opens presets, a next-date preview, and options to end on a date or after a total number of occurrences including this one. Custom rules use the due date, completion date or a list of future dates. Choose **×** beside the summary to clear a rule. Completing a task in EssorN Calendar generates its next occurrence in the source note. Each occurrence inherits the previous start, scheduled and end times, even if you complete it early or late. Multi-day tasks keep their span and any time blocks on the corresponding days.

Standard recurrence patterns keep their existing Markdown format. EssorN extensions include selected dates, lunar dates, Chinese holiday schedules, spaced review and end conditions. Other plugins may not interpret these patterns. Statutory schedules use the holiday and make-up day data bundled with the calendar. For years without data, working days follow Monday through Friday and holiday dates cannot be predicted.

## All tasks in Month

<img src="docs/screenshots/sidebar.png" width="806" alt="Three 13:00 tasks listed on the left and displayed side by side in the sidebar timeline on the right">

The three tasks that start at 13:00 appear on separate lines in the list and share one row on the timeline. Each card keeps its label color and time. The 14:00 task has the full width to itself.

Below the month calendar, use the heading to switch between **All tasks**, **Incomplete tasks** and **Completed tasks**. The list includes Markdown tasks across the vault, even those without the timeline prefix.

Use the filter beside **Completed** to see tasks finished today, in the last 2, 3, 7 or 30 days, or at any time. Choose **Custom** for a specific number of days or a maximum number of recent tasks. Scroll up over the number to increase it or down to decrease it.

The collapsible groups for open tasks are **Overdue**, **Today**, **Later**, and **No date**. All-day tasks that span today appear only in **Today**. For example, an all-day task running December 22–24 stays in **Today** on all three days and moves to **Overdue** on December 25 if still open. Other tasks use the deadline, falling back to the scheduled date and then the start date. Browsing other months leaves these groups relative to today.

The green **↔ 3 days** badge counts the calendar days a task covers. Hover over it for the full dates. In **Later**, multi-day tasks show the date range, such as **12/30–1/2**. In **Today**, a single-day task without a time shows **All day**. A multi-day task shows today's allocated time block first. Without a block, it shows the deadline or an orange **Last day** reminder. Clicking the time or date still edits the parent task.

Click a title to open the full editor. Press Command+S or Ctrl+S to save and keep editing. Escape discards changes since the last save.

An arrow to the left of a task expands or collapses its checklist. The fraction beside the title shows completed items out of the total. Unscheduled items appear in the expanded list. Group counts include only top-level tasks.

Click a checkbox to complete a task in its source note. Click the date, time, or calendar icon at the right of the row to choose or clear a date. Drag between two dates in either direction to set an inclusive multi-day span.

Right-click a single task and choose **Open source document** at the bottom of the menu to jump to the task’s line in its note. If the note is already open, its tab is reused. You can also hold Command on macOS or Ctrl elsewhere and click the task title.

To link an open document, use the sidebar. Right-click a task in its task list, all-day area or daily timeline. Check the file name and select **Link current document**. The link is saved immediately. Reopen the menu to see **Current document linked**. You can link several documents to one task.

Open the task editor and click a document name in **Linked documents** below the task labels to switch to its tab or open it in a new tab. Click **×** and save to unlink a document while keeping its file. The task line stores each link with an `%%ecn-doc%%` marker. Allow Obsidian to update links when you move or rename files.

Repeating tasks show their frequency next to the title. Hover over the checkbox to preview the next date. When you check it, a bubble appears above the checkbox or below it if space is tight. The bubble confirms which occurrence you completed and shows the next date and time. If the next occurrence is also overdue, the same title stays in **Overdue** with its new date. The final occurrence is marked **Last time**.

Choose **Undo** in the bubble to restore the occurrence and remove the task created by that action. You can undo successive completions in reverse order. If the affected tasks have changed, the plugin leaves your edits intact and reports that it could not undo the action. Click outside the bubble or press Escape to dismiss it. It closes automatically after 10 seconds. Hover or focus the bubble to pause the timer.

Click a single date to open the time picker or choose **All day**. Tasks without a time default to 30 minutes starting at the next quarter hour. For example, opening the picker at 10:07 selects 10:15–10:45. Opening it at 10:15 selects 10:30–11:00. Existing times are preserved. On today's timeline, a red line marks the current time and updates every minute.

The picker displays the day's other tasks as a read-only background, including time allocated to multi-day tasks. Each card uses the full lane unless it overlaps another task. Drawing over a card changes only the selection. Choose a duration and hover to preview a matching block. Click to place it or drag vertically to draw a new range in five-minute steps. Hold Alt for one-minute steps. Drag the block to move it or its upper and lower edges to resize it. Pinch or use Ctrl + scroll to zoom around the pointer.

Click either clock to open hour and minute wheels. Scroll over a number to adjust it directly, or type `09:07` or `0907` and use the arrow keys for one-minute adjustments. Changing the start shifts the end by the same amount. When the default selection crosses midnight, the end field indicates the next day. Choose **Apply** to save.

Click **+** beside the task list heading or right-click the heading and choose **Add task**. The date defaults to today. A multi-day task goes in the first day’s note. Clear the date to put an undated task in today’s note. If the daily note is missing, confirm creation to use your configured template.

## Daily notes

Opening a daily note from the month calendar and creating a task in the timeline use the same folder, filename format, and template. Daily note fields you haven't set in EssorN Calendar use the Daily Notes core plugin settings. The **Daily note task section** setting can point to a heading such as `## Agenda` or to an existing Markdown comment marker. Leave it blank to use **EssorN Schedule**. The plugin adds this section at the end of the note if it is missing. Previously written tasks stay in their source notes when you edit or move them.

**Timeline task prefix** limits the timeline to checkboxes that begin with that text. A new timeline task gets the same prefix in Markdown. You can also choose whether the prefix appears on the cards. EssorN imports these choices from Wunderland Calendar if you haven't saved a prefix setting. Clear the prefix to show every scheduled task.

### Journal templates

Go to **Settings → EssorN Calendar → Journal templates** to manage daily, weekly, monthly and yearly notes. Select a Markdown file for each period or use the pencil to edit its path and preview the filename. Clear the template path to create blank notes. Changes apply only to fields edited here. **Restore defaults** resets that period to its default settings.

If you're migrating from Periodic Notes, copy each period's note folder, filename format and template path into **Journal templates**. Save the settings and check the path previews. EssorN Calendar no longer reads the Periodic Notes configuration file.

On first installation, an empty template folder with no linked templates triggers a one-time offer. Choose periods, edit filenames or select **Maybe later**. The settings panel can create missing templates at any time. Existing files are never overwritten. The template folder is used for new templates only. Choose each note folder separately. All four bundled templates work without Templater.

<img src="docs/screenshots/journal-templates.png" width="800" alt="Journal settings with an existing daily template and three missing templates, shown in Chinese">

Browse the built-in English templates for [daily](templates/daily.en.md), [weekly](templates/weekly.en.md), [monthly](templates/monthly.en.md) and [yearly](templates/yearly.en.md) notes. The daily template leaves room for writing above the report, schedule and focus log. It creates no recurring checklists and makes no AI requests.

Use `{{created}}` in any of the four templates for the local creation timestamp. It defaults to `YYYY-MM-DD HH:mm` and accepts formats such as `{{created:YYYY-MM-DD HH:mm:ss}}`. For the selected day's ISO week use `{{date:GGGG-WW}}`. The [Chinese daily template](templates/daily.zh-CN.md) reserves separate sections for a report, scheduled tasks and focus sessions after the handwritten notes.

Daily templates support `{{title}}`, `{{date}}`, `{{time}}`, `{{yesterday}}`, and `{{tomorrow}}`. Formatted and relative dates such as `{{date+1d:YYYY-MM-DD}}` use the day selected in the calendar. Templater expressions run when Templater is enabled with **Trigger Templater on new file creation**.

In the sidebar calendar heading, click the month or year to open its note. **Today** returns to the current month. By default, monthly and yearly notes use the daily folder and filenames `YYYY-MM.md` and `YYYY.md`. Template dates refer to the first day of the month or year.

Weekly notes use the settings in EssorN Calendar first, then the Calendar plugin's weekly settings if available. Without either configuration, the calendar uses one Markdown file per ISO week in your daily note folder, such as `2026-W53.md`.
Use **Show week numbers** in **Month calendar** to control week-number visibility.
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

Use Obsidian 1.13.0 or later. When upgrading, keep the existing `data.json` to preserve your settings. Download `main.js`, `manifest.json`, and `styles.css` from the same [GitHub release](https://github.com/hhhynnn/EssorN-calendar/releases/latest). Put them in `.obsidian/plugins/essorn-calendar/` inside the vault where you want the plugin, then enable it under **Settings → Community plugins**.

## Build

Use Node.js 22.18 or newer.

```sh
npm ci
npm run verify
```

The installable files are in `dist/`.

## License

[MIT](LICENSE). EssorN Calendar has its own source, styles, and assets. The earlier calendar workflow inspired the pointer shortcuts and Markdown compatibility.
