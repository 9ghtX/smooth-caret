# Smooth Caret Hybrid Lite Editor

A userscript that draws a configurable decorative caret overlay on top of the native caret for standard text inputs and lightweight rich text editors.

The script is designed around one core rule:

**do not replace native input behavior**.

Instead of emulating the caret, selection, typing, or editor logic, it follows the native caret and renders a visual overlay above it.

## Features

- Decorative overlay caret for:
  - `input`
  - `textarea`
  - `contenteditable`
  - lightweight `ProseMirror`-style editors
- Multiple caret styles:
  - line
  - block
  - underline
- Native caret modes:
  - `ghost-native`
  - `hide-native`
- Adjustable color behavior:
  - use text color
  - custom color
- Adjustable animation:
  - none
  - blink
  - pulse
- Adjustable geometry:
  - caret width
  - caret height scale
  - underline height
  - block width
  - X/Y offsets
- Domain blacklist support
- Runtime settings menu through Tampermonkey
- Safer lightweight editor mode for rich editors

## Design Goals

This script prioritizes the following:

1. **Do not break typing**
2. **Do not interfere with native caret behavior**
3. **Stay reasonably lightweight in complex editors**
4. **Allow visual customization through configuration**
5. **Prefer safe fallback behavior over aggressive DOM hacks**

## How It Works

The script does **not** implement its own text editing system.

Instead, it:

1. Detects the currently active editable element
2. Determines whether it is a plain field or a rich editor
3. Computes the caret position
4. Draws a separate overlay caret using a fixed-position DOM element
5. Updates that overlay as the native caret moves

There are two main modes:

### Plain mode

Used for standard `input` and `textarea` elements.

The script reads:
- `value`
- `selectionStart`
- `selectionEnd`
- scroll offsets

Then it estimates the native caret position using either:
- mirror-based measurement
- canvas-based fallback measurement

### Editor mode

Used for `contenteditable`, `role="textbox"`, and `ProseMirror`-like editors.

The script reads:
- `window.getSelection()`
- `Range`
- DOM geometry from nearby nodes

This mode is intentionally conservative to avoid interfering with complex editors.

## Why This Script Exists

Most attempts to make a custom caret fail because they try to replace native browser behavior.

That quickly becomes fragile in cases like:
- IME/composition input
- soft wrapping
- rich text editors
- empty blocks
- browser-specific selection quirks

This script uses a safer approach:

- native caret remains the source of truth
- decorative caret is only a visual follower

## Limitations

This is a userscript that runs against arbitrary websites, so some limitations are unavoidable.

Known caveats:

- Some heavily customized search fields or composite widgets may not behave correctly
- Some websites use custom mirrored input systems that do not expose enough reliable state
- Rich editors can differ significantly in DOM structure and selection behavior
- Site-specific UI frameworks may require blacklisting or future adapters

If a website aggressively replaces or virtualizes input behavior, the safest solution may be to disable the script for that domain.

## Configuration

The script includes a settings modal available through the Tampermonkey menu.

Main configuration areas include:

- enable/disable script
- enable plain inputs
- enable rich editors
- native caret mode
- overlay caret style
- color mode
- animation mode
- size and offset controls
- editor safety options
- domain blacklist

## Recommended Defaults

For general usage:

- `moveAnimationMs = 60`
- `nativeCaretMode = ghost-native`
- `caretAnimationMode = pulse`
- `plainMeasurementMode = mirror`
- `editorSafeMode = true`
- `editorUseMarkerFallback = false`

These defaults aim to balance:
- visual smoothness
- compatibility
- lower risk in complex editors

## Installation

### From Greasy Fork

Install the script from its Greasy Fork page.

### From GitHub

You can also install it directly from the raw `.user.js` file in this repository.

## Development Notes

This project is intentionally biased toward stability over maximum cleverness.

If a behavior is unreliable, the preferred order is:

1. simplify the behavior
2. disable risky fallback logic
3. add an optional adapter or config flag
4. blacklist the problematic domain if necessary

## Reporting Issues

When reporting a bug, include:

- website URL or domain
- element type (`input`, `textarea`, `contenteditable`, custom widget, etc.)
- what the native caret does
- what the overlay caret does
- whether the issue happens only after typing, scrolling, resizing, or blur/focus changes
- screenshots or DOM snippets if possible

## Compatibility Philosophy

This script works best with:

- regular form fields
- simple textareas
- lightweight editor surfaces

It may behave poorly with:

- composite search widgets
- fully virtualized editor UIs
- sites with custom mirrored input engines
- heavily patched selection behavior

## License

MIT License

See [LICENSE](LICENSE).