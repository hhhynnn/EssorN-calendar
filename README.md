# EssorN Calendar

EssorN Calendar is a calendar and task planner for Obsidian. It reads Markdown checkboxes from your notes and shows scheduled tasks in a weekly calendar, a monthly calendar and a daily timeline. You can drag a task to change its date or time, or click a checkbox to mark it complete. The plugin writes each change to the original note.

The sidebar shows your daily schedule, unscheduled tasks and a Pomodoro timer. You can create daily, weekly, monthly and yearly notes from templates, and record focus sessions in your daily notes. All task processing happens locally and works offline.

[English guide](README.en.md) | [Simplified Chinese guide](README.zh-CN.md) | [Release notes](docs/releases/1.7.4.md)

## Getting started

1. Use Obsidian 1.13.0 or later. Open Settings, select Community plugins and search for EssorN Calendar. Install and enable the plugin.
2. Click the calendar icon in the ribbon to open the week view. Drag across an empty time slot, enter a title and save the task.
3. Open the daily note to see the new checkbox. To schedule a task while writing a note, press Space after its title and choose a time or label.

![Week view with overlapping tasks and a multi-day event](docs/screenshots/week.png)

## Privacy and storage

The plugin reads Markdown notes to find tasks and writes changes to the notes you edit. It saves preferences in the plugin settings and keeps local completion times and focus links in vault-local storage. It does not require an account or send notes to a server.

## Manual installation

Download main.js, manifest.json and styles.css from the same [GitHub release](https://github.com/hhhynnn/EssorN-calendar/releases/latest). Place them in the vault's .obsidian/plugins/essorn-calendar folder and enable the plugin. Keep data.json when upgrading to retain your settings.

## Build and test

Use Node.js 22.18 or later. Run npm ci and npm run verify. The build writes the installation files to dist.

## License

[MIT](LICENSE). The plugin uses [lunar-typescript](https://github.com/6tail/lunar-typescript) for lunar dates and holidays.
