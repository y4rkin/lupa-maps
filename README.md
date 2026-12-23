# <img src="icons/icon128.png" alt="" width="25"> Lupa

A Chrome extension that makes Google Maps load sharper satellite imagery.

![Off vs 2×](images/off-vs-2x.png)

Google Maps chooses how detailed its satellite tiles are based on the map's size in CSS pixels, and ignores your screen's pixel density. So the imagery often stays blurry until you zoom in one more step.

This extension renders the map larger internally (adjustable, 2× by default) and scales it back down to fit. As a result, the more detailed tiles load, while the search box, side panel and buttons keep their normal size.

Not affiliated with Google.

## Install

1. Download the latest `lupa-x.y.z.zip` from [Releases](../../releases/latest) and unzip it to a folder you'll keep. Chrome loads the extension from that folder, so deleting it removes the extension. You can also directly clone the repository instead.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select that folder.
4. Open Google Maps and reload the page.

Use the toolbar button to choose Off, 1.5×, 2× or 3×.

## Resource usage

Since the map is two-dimensional, the internal pixel count grows quadratically with the scale factor $s$. The GPU load and the number of tiles fetched naturally scale the same way:

$$
N_s = s^2 N_1
$$

where $N_1$ is the cost at native resolution.

## How it works

`main.js` runs in the page. It zooms the map container out with CSS `zoom` and fires a resize event so Maps re-measures it. It then patches `MouseEvent` coordinates so clicks, scrolling and drags line up with the enlarged map. Finally, it moves popups that Maps places at the cursor (right-click menu, hover cards, tooltips, route handles) back under the real cursor.

## License

[MIT](LICENSE)
