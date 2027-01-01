# Lap Analysis

Offline lap telemetry for iRacing `.ibt` files. One HTML file; nothing is sent anywhere.

## Launch
- macOS: open `Lap Analysis.app` (you can move it to Applications). It opens in its own window with Chrome, else Edge, else Brave, else your default browser.
  The app is not signed. If macOS blocks a copy that was downloaded or transferred, run `xattr -dr com.apple.quarantine "Lap Analysis.app"`. If the copy lost its execute bit, run `chmod +x "Lap Analysis.app/Contents/MacOS/lap-analysis"`.
- Windows and Linux: open `lap-analysis.html` in Chrome, Edge or Firefox.

## Import
Use the button or drop files on the window. iRacing writes `.ibt` files to `Documents/iRacing/telemetry` when logging is on (Alt+L). Importing the same recording again replaces it, however it was compressed, unless the new copy holds less of it (fewer complete laps, or as many and less driving, as a file cut short does): then the stored one is kept and the import list says so.

The app keeps what it read, not the files. After an update that reads more from them, sessions imported before are marked Import again, with what they lack and the file to pick; a banner at the top counts them. Importing the file again brings them up to date and keeps ticks, names, the reference lap and laps A and B.

A recording with no complete lap is imported too, if it holds an incomplete lap covering at least a tenth of the track and its header gives the track length. While no session of a track and car has a complete lap, only the Laps and Compare tabs are shown, with Sessions and laps and Lap traces, comparing the incomplete laps (lap A starts as the one covering most, lap B as the next); there is no reference lap, corners, segments, consistency or fuel view. A recording with a complete lap of that track and car brings everything back.

Compressed files can be imported as they are: `.zip` (stored, deflate or zstd; zip64), `.gz`, `.zst`, and `.tar`, `.tar.gz` or `.tar.zst`. A file is recognised by its first bytes, not its name. An archive with several `.ibt` files, in any folders, gets a line for each, and a bad one doesn't stop the rest; other entries are ignored. Everything is unpacked on this computer, one recording at a time, and sizes and checksums are checked where the file has them.

Not supported: `.7z`, `.rar`, `.xz` and `.bz2`; encrypted zips; archives inside archives; zstd with a dictionary or a window over 128 MB (`--long`); more than 2 GB from one recording. Unpacking `.zip` and `.gz` needs a browser with `DecompressionStream` (current Chrome, Edge, Firefox and Safari have it), and browsers can't open a `.gz` made by joining several together.

## Sessions
Import, at the top of the page, takes any number of files; so does dropping them on the page. While they are read each has a line of its own. Afterwards those that went well are counted in one line, which goes by itself after 10 seconds or with Dismiss, with a button to each other track and car among them. A file that failed, or that came with a warning, stays listed until you clear it. A batch for one track and car shows it; a mixed batch leaves the one you were looking at.

Imported sessions, beside the page or at the top of the Laps tab, lists everything you have imported, grouped by track then car, or by car then track. Choose a track and car to analyse it, or a session to jump to its laps. Only the entry for what is on show starts open; what you open or close stays so. Each session shows its number of complete laps and the fastest ticked one.

Settings holds the speed unit, how sessions are grouped, Include laps with incidents (which applies to every track), the reference lap and Remove all sessions. Laps with incidents start unticked; including them starts those within 3% of the best ticked. Laps you tick or untick by hand stay that way. A line at the top of the page says how many laps are used and how many more with incidents would count, with a button to include them or leave them out. Under it, the segment with the most time available leads to its traces.

The reference lap is lap A, so that the time tables compare against the lap you are studying; when lap A is an incomplete or unticked lap it is the quickest ticked lap with no flag. Choose one in Settings to keep it, for that track and car, whatever lap A is; Same as lap A lets go of it.

The chosen track and car's laps are listed under Sessions and laps on the Laps tab, closed until opened; it stays as you left it, and opens by itself when no lap is ticked or a session is chosen in the side panel. Ticked laps are compared; How laps are chosen, there, says which start ticked. A lap shows its main flag, with a +n button for the rest. Removing a session can be undone for 20 seconds (longer while the pointer or keyboard focus is on the notice); it is deleted at once, so closing the window keeps it deleted.

Wet sessions of a track and car are a group of their own, listed after the dry one and marked Wet, so wet laps are judged against wet laps. A lap in the other condition from its group is flagged wet or dry and starts unticked.

## Views
Five tabs: Laps (Where the time is, with each segment's available gain first, and the list of laps), Compare (Lap traces), Corners, Consistency and Fuel. A tab with nothing to show is hidden. The bar with the tabs stays at the top while you scroll and holds laps A and B and, unless the side panel stands open beside the page, the track and car; in a window under 500 px high it scrolls away with the page. Below 1120 px wide the side panel of sessions is on the Laps tab only. On a narrow screen the corner and downshift tables show their main columns, and More columns shows the rest.

One corner is selected at a time. A turn number above the traces, or a corner or segment name in the tables, zooms to it, and Show on traces on the Corners tab does the same for what is chosen there. That is a corner or a segment: choosing a segment, or zooming to one anywhere, shows it there as it shows a section, and the whole lap goes back to the corner. The tab, and for each track and car the zoom, corner and chosen laps A and B, are kept over a reload.

Besides a corner or a segment, any stretch of 30 m or more can be picked (not across the start/finish line): drag across a trace with a mouse, or choose Custom section in the list on the Compare tab and move the ends, or the whole of it, on the strip above the traces, by mouse, finger or keyboard (arrows 1 m, Shift or Page Up and Down 25 m). While there is a section, lap A against lap B starts with its row, and the Corners tab shows it as it shows a corner: section time for every ticked lap, typical time and spread, braking, speeds, throttle, grip, locks and slides, and downshifts. With incomplete laps only, A and B are compared over a section both cover.

- Lap traces: with GPS position, a panel shows how far to the side lap B ran from lap A, and zooming to a corner or segment draws both racing lines with brake-point ticks and the measured track edges. Enlarge, or a tap on that map, shows the lines over the whole lap full screen: pinch, drag, wheel or the buttons to zoom and pan, step between corners, and slide along the lap to read both laps and each one's distance to the edges. Map colour paints the track map by time gained, speed or pedals.
- More laps: up to three more can be added to the two on the traces, one at a time or with Add 3 quickest (Add 3 quickest here while zoomed to a stretch, taking them from the list below). They are dashed and lettered, appear on the line maps and G-G diagram too, and on a phone the readout sits in a strip above the traces, keeping the last reading when you lift your finger or scroll.
- Quickest through a stretch: while zoomed to a corner, segment or custom section, a list above the traces gives the five quickest laps through it, with the time, gap, lap time and its place, minimum and exit speed, and buttons to put a lap on the traces as A, B or an extra. A quick stretch can come from a slow lap, so unticked laps that were clean there are listed too, each saying why it is unticked: iRacing accepted the lap, no incident came within 50 m either side of the stretch, and the car never went under 20 km/h in it. A lap with a pit visit or a reset is listed only where its samples show that happened elsewhere. Using an unticked lap from the list doesn't tick it: it is on the traces and compared in the A against B tables, marked unticked, and changes nothing else; it is let go once it is off the traces. When an unticked lap was quicker through a stretch than every ticked one, the Corners tab says so.
- G-forces and grip: lateral and longitudinal g and the share of grip in use, as traces and a G-G diagram, and grip used and peak lateral g in the corner tables. The limit is the most this car has shown on this track, not the tyre’s. Only the gear panel starts shown; tick the others above the traces, and the choice is kept. The g readings are the car’s own; nothing is estimated where they are missing.
- Gear and downshifts: the traces show the gear, and on the Corners tab a table lists where each lap made its downshifts into the chosen corner, how fast, with how much steering and brake, and the lateral g the car measured then. A downshift is marked Turning + braking when that reading was at least 50% of what these laps reach in bends and the brake was over 5%; it is a sign of risk, not proof of cause. A lap without G-force readings lists its shifts but isn’t checked: import it again if it came from an older version.
- Corner by corner: for the chosen corner, each lap's corner time and gap to the best, then lap time, brake, turn-in, entry, minimum and exit speeds and throttle. Sort by corner time or lap time. Corner time is measured between the same two places for every lap (given in metres under the table), so read it with exit speed: a quick corner with a slow exit can lose time on the next straight. The table shows the first five laps in that order with laps A, B and the reference; a button shows them all. The lap by lap lists for locks and slides and for downshifts open on request.
- Definitions where the words are: a dotted underline marks a heading, column, trace title or legend key that explains itself when tapped, pointed at or opened from the keyboard. The full list stays in Definitions and caveats.
- Holding a reading: press Lock on a phone, or click a trace with a mouse (L or Enter from the keyboard), and the reading stays in the window while you scroll through the traces and the G-G diagram. Unlock, or Esc, lets go.
- Locks and slides: where a wheel locked or spun, the car slid, or it understeered, from the wheel speeds, the car's sideways movement, the steering and the G-forces. A panel under the traces has a lane per compared lap, with a row each for front lock (F), rear lock (R), wheelspin (W), slide (S) and understeer (U); the line maps mark them on laps A and B; the readout names them; and Corner by corner counts them over every complete lap, ticked or not, and lists, lap by lap, those with any at the chosen corner. Tick Locks and slides above the traces for the panel and the marks. Grip used over 100% is not by itself a slide: it means more G than the car has usually shown at that speed.
- Consistency: typical time, typical loss and spread for each segment, and the spread of the main figures at each corner. Needs at least three ticked laps.
- Fuel and stints: lap time and fuel used over a session, a table of stints and a race fuel calculator. It uses every complete lap, ticked or not.

## Where data lives
In the browser's IndexedDB (database `lap-analysis`) on this computer: the samples of complete laps and your choices, not the raw files. Clearing site data erases it.
- Chrome, Edge, Brave: all `file://` pages share one storage area, so moving the app keeps your data. Each browser and each profile has its own. The launcher uses the profile named `Default`. Other local HTML files opened in that profile could read it.
- Safari and Firefox: storage for local files may be tied to the file's location, or not kept at all. Keep the file or app in one place, and expect to re-import after moving it. This has not been tested in Safari.

## Rebuild and test
From the `source` folder (output goes to `source/dist`):

    node build.mjs
    node --test test/*.test.js        # parser and analysis
    pip install -r test/requirements.txt && python3 -m playwright install chromium   # once, for the browser tests
    python3 test/run_browser.py       # the built page in a browser; name tests to run only those, e.g. views wet

To use a browser that is already installed, skip `playwright install` and put the path of its program (Chrome, Edge or Brave) in `CHROMIUM`.

The tests make their own recordings, except `sebring.test.js` and `browser.py`. Those need two real Sebring recordings that are not in the repository, and are skipped unless `IBT_DIR` is the folder they are in. Two checks in `sebring.test.js` also compare with the results of the original Python analysis (`IBT_TRUTH`).

GitHub runs all the others on every pull request and before every deploy (`.github/workflows/test.yml`).

When the parser (`src/ibt.js`) starts to store something new in a session, raise `DATA_VERSION` there, say in its comment what the number added, and name it in `missingData` in `src/analysis.js`. Stored sessions with a lower number are then marked to be imported again. Don't work out stand-ins for data that importing again provides.

## Limits
- Lap times, ticks, the reference lap, segments, consistency, fuel and the list of the quickest through a stretch use complete laps only, from one start/finish crossing to the next.
- The list of the quickest through a stretch judges an unticked lap only by what is stored. Where the samples can't show when a pit visit or reset happened (no surface channel, or no trace of it), the lap is left out, as are laps stored before the app kept whether iRacing accepted them.
- With incomplete laps only, the track map and track edges are measured along the lap that covers most, so both stop where it does, and the traces are zoomed by dragging with a mouse or pen (or + and − on a keyboard); on touch, use Enlarge.
- Incomplete laps (out of the pits, ended by a tow or the end of the recording) covering at least a tenth of the track can be chosen as lap A or B in the bar at the top, and are compared over what they cover. A file with neither a complete nor a usable incomplete lap is refused, as is one with no complete lap and no track length in its header.
- G-forces are never estimated. The grip limit and grip used come from complete laps with G-force readings, so a track and car with only incomplete laps has none; they describe what this car has done there, not what it could do.
- A lock is a wheel more than 15% slower than the car is rolling there with the brake over 5%; wheelspin, one more than 10% faster with the throttle over 20% and the brake off; a slide, the rear axle's direction of travel over 8° from where the car points, at 40 km/h or more. Each lasts 0.1 s or more. The inside and outside wheels in a bend are allowed for with a typical 1.5 m track width. These are fixed judgement values, not measured for each car. The app's Definitions give the rest.
- Understeer is steering over 1.25 times what this car usually needed at that speed for its best cornering, without more lateral g, for 0.2 s or more. The usual figure is learned from the complete laps of the same track and car, so it is relative to how the car was driven there: one that understeers everywhere can look normal. It is left out on kerbs, in slides and while a front wheel locks. Without enough laps to learn from it is shown as unknown, not as none.
- The line maps draw brake ticks and the marks for locks and slides for laps A and B only, and the G-G figures and lap-against-lap tables are for A and B.
- Corners and segments are detected (numbered C1…) except at Sebring International and Circuit Bugatti, which have built-in turn tables with the official numbers (Bugatti’s windows were measured on wet laps in an F4 car, and its braking zones checked against dry ones). Detection takes the middle curvature of the ticked laps at each metre, so changing the reference lap doesn't renumber corners; ticking or unticking laps occasionally can, when a gentle bend is on the edge of counting. Bends gentler than about 700 m radius are not counted as corners, and a right-left may count as two.
- The brake board counts down to the reference lap's turn-in. The files don't hold the circuit's real board positions, so those can differ by a fixed amount at each corner.
- Laps are compared only within the same track, configuration and car, and wet or dry.
- A lap iRacing gave no time because it did not accept it is flagged invalid, starts unticked and is never the best that others are judged against. Ticked by hand, it is compared like any other, with its time measured at the line.
- Times run on the recording's tick count, which agrees with iRacing's lap times; its SessionTime slips by a sample (17 ms) now and then.
- A lap is wet if the track was very lightly wet or wetter on average over it, and a session is wet if most of its complete laps are (of its incomplete ones, if it has none). Wet and dry laps of a track and car are kept in separate groups and so can't be compared with each other. Recordings without the track wetness channel count as dry.
- The files hold no map of the circuit. Track edges are measured from where your laps ran over the painted line or put a wheel on a kerb, so they exist only where a lap did that, and are left out elsewhere. To fill the gaps, drive one slow lap with the middle of the car over the left white line and one over the right, and import it; incomplete laps and other cars count. On the track this was checked on, an edge from one lap and from the others usually agreed to about 0.3 m. Neither edges nor lines are better than the GPS position. Sessions imported before this was added need importing again.
- Comparing lines across sessions imported before the app kept their position needs those files imported again.
- The app doesn't read the car's tank size.
- Sector splits are at the start/finish line, so a corner that straddles it is split between the first and last segment.
- Drag-to-zoom needs a mouse or pen; on touch use the corner and segment list.
