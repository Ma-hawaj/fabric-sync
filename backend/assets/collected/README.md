# Order-collected (thank-you) card artwork

`artwork.jpeg` is a **placeholder**: a plain bilingual card ("شكراً لك! / Thank
you for collecting your order") rendered from `placeholder.html` in this folder
with the bundled Thmanyah Serif Display and Space Grotesk fonts. It holds every
fixed label. The server only draws the live values on top, from
`backend/templates/collected-card.svg`.

## Replacing it with the designer's artwork

Supply a 1080 × 1920 portrait image (another 9:16 size is scaled to fit) that
carries all fixed text, labels and branding, with room for three values. Each
value is right-aligned to a right edge (x) and sits on a baseline (y), in
1080 × 1920 pixels:

| Field                               | Right edge | Baseline | Max width |
| ----------------------------------- | ---------- | -------- | --------- |
| Customer name(s)                    | 918        | 1030     | 700       |
| Receipt (`INV-<number>`)            | 918        | 1270     | 700       |
| Collection date (`DD-MM-YYYY`)      | 918        | 1510     | 700       |

Values are Space Grotesk Medium, 44 px for the name and 40 px for the others,
and shrink to fit the width. If the new design puts the fields elsewhere, update
`POSITIONS` (and if needed `MAX_TEXT_WIDTH`) in
`backend/src/features/notifications/collected_image.rs`.

To use it, either replace `artwork.jpeg` here (needs a rebuild) or point
`COLLECTED_ARTWORK_PATH` at the file (no rebuild). Either way, the card
fingerprint changes, so previews made before the change get a fresh card
instead of being reused.
