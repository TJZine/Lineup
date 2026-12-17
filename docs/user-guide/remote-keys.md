# Remote Control Reference

Lineup supports the LG Magic Remote and basic IR remotes. Keyboard equivalents
are useful during browser development. Actions depend on the active screen and
any open dialog.

## Button mapping

| Remote button | Keyboard key | Action |
| --- | --- | --- |
| **D-Pad** | Arrow keys | Move focus or navigate the active view. |
| **OK / Wheel Click** | Enter | Activate the focused control. |
| **Back** | Backspace / Esc | Close the active view or go back, as described below. |
| **Guide / Green** | `G` / F2 | Open Guide from Player. In Guide, keep the current view or reopen it if hidden. |
| **Yellow** | F3 | Open Settings from Player or Guide. Press again in Settings to return. |
| **Info / Red** | `I` / F1 | Toggle expanded Player details while watching, when no Guide or dialog is open. |
| **Blue** | F4 | Open the Lineup menu in Guide from Player or Guide. |
| **CH +** | Page Up | Previous channel in Player, or page up in Mini Guide or Guide. |
| **CH -** | Page Down | Next channel in Player, or page down in Mini Guide or Guide. |
| **Play / Pause** | — | Control playback in Player. In Guide, Play moves focus to now. |
| **Rewind / Fast Forward** | — | Seek backward or forward in Player when playback permits. |
| **Stop** | — | Stop playback in Player. |
| **0–9** | 0–9 | Enter a channel number where channel input is available. |

## Context routing

| Context | D-Pad / OK | Back | CH + / CH - |
| --- | --- | --- | --- |
| **Player, controls hidden** | Up opens Mini Guide. Down or OK reveals compact controls. | Opens Guide. | Previous / next channel. |
| **Player, compact controls** | Navigate and activate actions. Down from the last action can expand details. | Hides controls. | Previous / next channel. |
| **Player, expanded details** | Navigate actions and the details reader. Select an action to open its controls. | Hides Player details and controls. | Previous / next channel. |
| **Player, audio, subtitle, sleep or more-info view** | Navigate and select the available options or controls. | Returns to the parent Player controls. | No channel change. |
| **Mini Guide** | Up/Down browse, OK tunes the selected channel, Right opens Guide. | Hides Mini Guide. | Page up / down. |
| **Guide** | Arrows navigate the grid and controls. OK selects the focused item. Play returns focus to now. | Closes an open menu, picker or toolbar interaction first. At the Guide root, Back hands exit to webOS. | Page up / down. |
| **Settings and other screens** | Navigate and activate the focused control. | Closes a local picker or returns to the previous screen when available. | No background channel change. |
| **Modal or recovery dialog** | Navigate and activate the dialog's controls. | Dismisses only when the dialog permits it. | No background channel change in protected dialogs. |

The **Lineup menu** in Guide offers Now playing, Settings, Channels, Set up
channels and Switch server. Now playing is available when a picture is tuned.

Long-press **Back** belongs to the webOS system. Lineup does not assign it a
separate action.

## Magic Remote Pointer

The Magic Remote pointer works like a mouse. Click a visible button or Guide
grid item directly to activate it.
