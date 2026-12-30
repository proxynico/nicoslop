# nicoslop

## Original · installed command and report

The command is plain text, JSON and exit status. The page in `src/page.blood` is a narrow black reading column with system sans text, white totals, square group links, gray severity keys, expandable code and yellow token marks. The page uses committed default branches. Its links, anchors, limits and labels belong to that renderer alone. The icon in `assets/nicoslop-icon.svg` belongs to both versions.

## Review · opt-in experiment

Only `review/` uses the following rules. Removing that directory and this section leaves the installed command and page alone. The switch, source disclosures around terminal output and sample controls belong to the experiment, including when Original is selected.

### Put one question in front of the reader

A reader should see the places that changed and the places that did not, together. Orient them with the project and what was scanned. Show the comparison immediately. A choice only drafts a note. No automatic edits, approvals, sends, saved decisions or success colors.

- Give a partial edit a counted headline such as **1 of 3 places edited**. Color only the first number orange. Say **Identical at base** when that describes earlier code. Never call this an unfinished fix.
- Follow with the kind and length, then a short finding such as **One line differs now**. Use **All source** on its right. Under the rule, show the edited place first and every other location in its own row. Distinguish strict matches from **Advisory only**. Label an empty check, insufficient draft or failure explicitly.
- In each row, stack role over the path and line range. Start the path with a turning disclosure chevron. Place the current differing line beside it with a quiet line number. Underline the differing characters. Keep whole digits together, so the entire 40 is underlined when compared with 20. Expand source inline. **All source** becomes **Fold source** when every place is open. Keep the native token marks in committed source. Where line alignment would mislead, show the ranges open. Show one shared reading when all lines match.
- Use **Revisit edit** on edited places and **Update** and **Keep** per unchanged location. No default. Pressing again clears the choice. Title additions **New copy**, in chalk. Give them one group decision, **Reuse** or **Keep separate**, below the last row. Use the native kinds Identical, Nearly identical and Loosely similar. The change note covers every group. Other scopes include the current group and groups with choices. Offer one reason field for the entire note, **Undo** and one **Review note** button. Nothing changes outside this document. Include any optional worked example in the same grid and identify it as a sample. Never invent an example result.

### Materials

Use the system code face throughout, `ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`. Tabular digits, line height 1.5. True black ground, chalk `#f7f6fa` text, secondary `#aaa8b4`, hairlines `#333239`, control edges `#514f58`. Take orange `#ff8a5c` from the icon for the edited role, its changed characters, active group, proposed choices and primary action. Lavender `#c9c2e6` marks other differences, links and focus. Color always has a text, position or underline cue. No decorative panels or shadows.

Use sentence case. Left-align everything except amounts. Headlines are bold with tracking around −0.07em and tight leading. Use 18px section titles, 15px body and code, 13px metadata and 16px inputs. Secondary actions are underlined. Group related choices in one 1px outline, corners 9px outside and 7px inside. A selected version is chalk with black text, a proposed decision orange with black text. Keep all targets at least 44px tall. Provide a 2px lavender focus ring with 3px clearance. Transition only color and disclosure rotation over 120–140ms, none for reduced motion. Keep figures still.

### Composition

**Desktop** · Center a 92% wide sheet capped at 1360px. Across the top, the 30px icon with lowercase bold 24px wordmark sits opposite **Original / Review**. Use 20px vertical padding and a fine rule. The scope line follows, with optional sample modes aligned right. Leave 5vw up to 68px before the comparison. Use a flexible reading area and a 23vw right column (260–334px) separated by the same open gap. Align the 4.05vw headline (36–62px) with the group index. Rule the rows horizontally with 20px padding above and below. Align paths, differing lines, any sample amounts and decisions down consistent columns. At 1200px and below, move the current line directly under the path. Wrap the range rather than clipping it. The right column lists groups by first file and finding. Put the draft 36px below, with the reason and solid orange full-width action. With one group, skip the index.

**Phone** · Below 950px move the draft below the evidence and open the group list from the count beside the subtitle. Below 650px leave 16px and safe areas at the edges. Use a 25px icon and 20px wordmark, a 7.6vw headline (26–38px) and 14px body. Put the optional sample modes above the scope. Stack the differing line below the file. Keep any amount on the right. Put a full-width, equal split choice under each unchanged place. Wrap paths and code, retain indentation, allow zoom, and keep the page free of sideways scroll. A single focused dialog shows the complete unsent note and copy action. Escape or Close returns to the same work.
