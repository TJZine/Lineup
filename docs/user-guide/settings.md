# Settings

Press **Yellow** (F3) from Player or Guide to open Settings. You can also
select Settings from the Lineup menu in Guide.

Settings has a category rail on the left and controls on the right.

## Appearance

| Setting | Description |
| --- | --- |
| **Theme** | Choose the visual style for Lineup. |
| **Artwork Background** | Choose Artwork Bleed, Theme Default or Artwork for the Guide info background. |
| **Overlay Transparency** | Adjust the opacity of Player overlays. |
| **Use Clear Logos** | Show clear logos when available, with text titles as the fallback. |

## Guide

| Setting | Description |
| --- | --- |
| **Manage channels** | Search, edit and organize the saved lineup. |
| **Library Tabs** | Filter the Guide by source library. |
| **Now Watching Banner** | Show the current channel and program above the Guide. |
| **Guide Hours** | Show a 2-, 3- or 4-hour window. The Guide's Hours control also cycles through these values. |
| **Channel Source Labels** | Show each channel's source beside its name. |
| **Past Items** | Choose how much past programming to show. Auto keeps the current slot for shows and at least 15 minutes for movies. |
| **Aggressive Guide Preload** | Uses more memory to reduce loading in very large guides. |

## Playback

| Setting | Description |
| --- | --- |
| **Keep Playback Running in Settings** | Continue video while Settings is open. This uses more CPU and GPU. |
| **HDR Fallback** | For eligible Dolby Vision MKV files with an HDR10 base layer, choose Off, Prefer HDR10 (Direct Play), or Force HLS/Transcode. |
| **Transcode Quality** | Cap Plex transcoding bitrate and resolution. Direct Play is unaffected. |
| **Compact Controls Timeout** | Set how long compact Player controls remain visible after inactivity. Expanded details stay open. |
| **Transcode Compat Mode** | Send minimal Plex parameters if transcoding fails. |

## Audio & Subtitles

| Setting | Description |
| --- | --- |
| **DTS Passthrough** | Enable when an eARC receiver supports DTS. |
| **Direct Play Audio Fallback** | Allow a compatible audio track to keep video in Direct Play. |
| **Subtitle Mode** | Control subtitle delivery as described below. |
| **Preferred Subtitle Language** | Override the Plex user preference. Auto follows Plex when the saved override is cleared. |
| **Prefer Forced Subtitles** | Prefer forced (partial) subtitles over full subtitles during auto-selection. |

### Subtitle modes

| Mode | Description |
| --- | --- |
| **Off** | Do not auto-select subtitles. |
| **Direct only (fastest)** | Use subtitles that can be delivered directly. |
| **Standard (avoid transcoding)** | Allow text extraction while trying to avoid burn-in transcoding. |
| **Full (Burn-in, default)** | Allow all subtitle types, including burn-in that may require transcoding. |

Preferred Subtitle Language and Prefer Forced Subtitles are available when
Subtitle Mode is enabled. A track selected in the Player applies to the current
program or stream.

## Accessibility

| Setting | Description |
| --- | --- |
| **Reduce Motion** | Reduce animations. TV system motion settings still apply. |
| **Large Focus** | Increase focus outlines throughout the app. |

## Account

Use **Switch profile** to choose a Plex Home profile, **Switch server** to
choose another Plex Media Server, or **Sign out** to sign out on this TV.
**Show Profile Picker on Startup** prompts for a profile on a cold launch.

## Support

**Collect Support Report** is off by default. When enabled, it records limited
event codes, times and outcomes locally on this TV. Reports are not sent
automatically. Use **View local report** to read the sanitized report,
**Clear local report** to remove it, or **Offline notices** to read bundled
license text.

**Debug Logging** enables verbose console output. **Subtitle Debug Logging**
logs subtitle track state with tokens redacted.

## Navigating Settings

- Use **Up/Down** to move between categories or controls.
- Press **Right** on a category to enter its controls.
- Press **Left** from the controls to return to the category rail.
- Press **OK** or **Right** on a selection to open its options.
- Press **Back** to close an open picker or leave Settings.

## See also

- [Subtitles Guide](subtitles.md)
- [Remote Control Reference](remote-keys.md)
