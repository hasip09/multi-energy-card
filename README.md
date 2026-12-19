# Multi Energy Card

A Home Assistant Lovelace card that shows your whole house as a hub with every load around it — including hierarchical sub-meters nested under parent meters — and animated pulses running along each wire at a speed that follows the power flowing.

![Preview with solar feeding the battery](images/preview.png)

Two batteries side by side with the solar generating (up to three are supported, see [Several batteries](#several-batteries)):

![Two batteries with solar generating](images/dual-battery.png)

Without `solar_battery` the layout puts the car charger above the pylon and the battery at the bottom:

![Preview without solar_battery](images/preview-no-solar-battery.png)

- Pylon for the grid, tall battery graphic (fill follows state of charge, purple shimmer while charging, outline glows
  green to red as discharge approaches the inverter limit)
- Optional solar panel icon: the sun, rays and panel cells light up in proportion to total output, with a cable to the house and (optionally) one straight to the battery, each with its own reading
- Grid-fed loads such as an EV charger sit above the pylon, fed from the grid rather than the battery
- Optional **Hybrid Inverter** node between Grid / Solar / Battery and the House hub (works with or without a dedicated inverter power sensor, plus optional extra reading like temperature), supporting dedicated **Inverter-fed branches** (`source: inverter`) that automatically deduct from house consumption
- **Electrical Panels / Distribution Boxes (`panel: true` or virtual `panel:*`):** add unlimited virtual (auto-summing) or metered breaker panels right from the visual editor, drag devices into them, and feed each panel from the House, Hybrid Inverter, or Grid
- Up to 19 top-level loads in two rings around the house; outer connectors fork into two curves as the count grows
- Nested sub-devices (sub-meters): drag and drop any device underneath another meter in the visual editor (or set `parent:` in YAML), with automatic unmeasured remainder ("Other") calculation, EV charger marking (`ev_charger: true`), custom icons on any ring or sub-device, and zero double-counting
- Ring loads auto-hide when idle; each device keeps its colour; glow grows with power

## Install

### HACS / Home Assistant Marketplace (custom repository)
1. Open HACS (or the Marketplace, on 2026.11+) and add `https://github.com/hasip09/multi-energy-card` as a
   **custom repository**, category **Dashboard**. (You may need to connect a GitHub account to add custom repositories.)
2. Install **Multi Energy Card** and reload the browser.

### Manual
Copy `multi-energy-card.js` to `/config/www/` and add a dashboard resource:
`/local/multi-energy-card.js` (type **JavaScript module**). Add `?v=2` etc. to the URL when you update it.

See [`example-dashboard.yaml`](example-dashboard.yaml) for a fuller, commented config.

## Nested sub-devices (Sub-meters)

If you have a main meter that measures an area or sub-panel (for example a **Garden** meter measuring 500 W total) along with individual sub-meters underneath it (for example **Pool Pump** at 200 W and **Garden Lights** at 100 W), you can nest the sub-meters under the parent device:

```yaml
subdevice_display: always   # always (default) | inline | popup
subdevice_other: true       # show unmeasured remainder (200 W) as "Other"
devices:
  - entity: sensor.garden_power
    name: Garden
  - entity: sensor.pool_pump_power
    name: Pool Pump
    parent: sensor.garden_power
  - entity: sensor.garden_lights_power
    name: Garden Lights
    parent: sensor.garden_power
```

- **Visual Editor:** In the **Devices** tab, drag any device onto another device to nest it underneath (or drag to the top drop bar / click `↑` to move it back to top level). You can also choose **Parent device** inside each device's **Options**.
- **Display modes (`subdevice_display`):**
  - `always` *(default)*: Active sub-devices appear directly on the card as connected branches radiating from the parent meter with animated power pulses.
  - `inline`: The parent shows a child-count badge; click it to fan out its sub-devices in place.
  - `popup`: The parent shows a child-count badge; click it to open a pop-up listing all sub-devices (and a button to open the parent sensor's details).
- **No double-counting:** The parent reports its own meter reading, and only top-level ring devices are subtracted from the house load when calculating `unknown`.
- **Unmeasured remainder (`subdevice_other: true`):** Any power measured by the parent beyond its direct sub-meters (`parent - sum(children)`) is shown as a dashed **Other** sub-node while above `hide_below`.
- Supports multi-level nesting (children under children) with automatic cycle protection.

## Grid import / export history

Click the pylon to see how much you imported from and exported to the grid over any period. Enter a start and end (or use Today / Last 24 h / Last 7 days) and the pop-up shows a line chart of the grid power with the two totals in kWh. Close it with the Close button or Esc.

![Grid import and export history pop-up](images/grid-history.png)

The totals come from the recorded history of your grid sensor: each reading is held until the next one and the power is integrated over time (import is the positive part, export the negative part, after `grid_invert`). Ranges over 7 days use Home Assistant's long-term hourly statistics instead, where import and export are netted within each hour, so they read slightly lower than a power-based figure over short ranges. Home Assistant only keeps detailed history for 10 days by default (the recorder's `purge_keep_days`), and the grid sensor needs a `state_class` for long-term statistics to exist.

## Several batteries

For a house with more than one battery (up to three), keep the first battery in the usual `battery_*` keys and list the others under `batteries`:

```yaml
battery_name: Garage
battery_charge: sensor.garage_charge_power
battery_discharge: sensor.garage_discharge_power
battery_soc: sensor.garage_soc
inverter_limit: 5000
batteries:
  - name: Loft
    charge: sensor.loft_charge_power
    discharge: sensor.loft_discharge_power
    soc: sensor.loft_soc
    inverter_limit: 3000   # optional; defaults to the top-level inverter_limit
    solar_battery: sensor.loft_solar_input   # optional; solar going straight into this battery
```

The batteries sit side by side and are treated as connected in parallel: there is one combined wire each for grid, solar and house, joined to every battery by a bus, and the pulses on those wires follow the combined power. Each battery shows its own name, charge level, power and outline colour (against its own `inverter_limit`). With two or three batteries `battery_scale` is capped at `medium` or `small` so the row stays compact. Direct solar input is set per battery: `solar_battery` at the top level is battery 1's, and each entry of `batteries` can have its own. The card adds them up for the one combined solar-to-battery wire, so a unit with no panels simply leaves it out. Pack charging alone doesn't say where the power came from (a battery can also charge from the house AC), so point `solar_battery` at the sensor that measures the panels' direct input, not the pack charge. In the visual editor the extra batteries are on the Power tab. They take part in `column_order` like a single battery.

## Configuring

The visual editor has tabs for Power, Devices, Groups, Display and Labels:

![The visual editor tabs](images/editor.png)

Add the card from the dashboard editor and use the visual editor. It has five tabs: **Power** (grid, battery and solar sensors), **Devices**, **Groups** (greyed out until grouping is on, with a preview of the groups your devices fall into), **Display** (thresholds and timings) and **Labels** (text overrides). The **Devices** tab lists
every power sensor the card can use, discovered and configured alike. Tick a sensor to show it and open **Options** to
set its name, icon, colour, fed from grid directly (e.g. EV charger) and always-show; untick it to leave it out (its options are hidden). With
`auto_discover` on, sensors are shown unless unticked; with it off, only ticked ones are. A sensor that is not listed can be
added at the bottom.

## Example

```yaml
type: custom:multi-energy-card
title: House Consumption
grid: sensor.grid_power            # + import, - export (grid_invert: true to flip)
battery_charge: sensor.battery_charge_power
battery_discharge: sensor.battery_discharge_power
battery_soc: sensor.battery_soc
solar: sensor.solar_power          # optional: solar going to the house (W)
solar_battery: sensor.solar_to_battery  # optional: solar going straight into the battery (W)
solar_max_power: 6000              # W - total array capacity, icon fully lit at this output
inverter_limit: 11000              # W
fuse_rating: 100                   # A
devices:
  - entity: sensor.car_charger_power
    source: grid                   # fed from the grid, shown above the pylon
    name: Car Charger
    icon: mdi:car
  - sensor.fridge_power
  - entity: sensor.heat_pump_power
    always_show: true
```

## Options

| Option | Default | Description |
|---|---|---|
| `grid` | required | Grid power sensor (W) |
| `grid_invert` | `false` | Set if your sensor is + for export |
| `grid_current` | | Grid amps sensor, or a list of per-phase sensors (the highest is used). Otherwise amps = W / (`grid_voltage` x `phases`) |
| `phases` | `1` | 1, 2 or 3. Set 3 on a three-phase supply so the pylon colour isn't ~3x too high when there is no current sensor |
| `grid_voltage` | `230` | Number or voltage sensor |
| `battery_charge` / `battery_discharge` | | Power into / out of the battery (W) |
| `battery_soc` | | State of charge (%) |
| `solar` | | Optional: solar power going to the house (W). Adds a solar icon with a cable to the house |
| `solar_battery` | | Optional: solar power going straight into the battery (W). Adds a second cable from the panel to the battery |
| `solar_max_power` | `6000` | Total array capacity (W); the icon is fully lit when `solar` + `solar_battery` reach this |
| `battery` / `battery_invert` | | Single signed battery sensor fallback |
| `grid_extra`, `solar_extra`, `house_extra`, `battery_extra` | | Optional second sensor shown in a small circle on the pylon, solar panel, house or battery (see [Extra readings](#extra-readings)). Batteries 2 and 3 take `extra` inside `batteries:` |
| `extra_size` | `small` | Text size of the extra readings: `small`, or `large` (2 px bigger) |
| `kw_decimals` | `1` | Decimal places for readings of 1 kW or more: `1` (1.2 kW) or `2` (1.23 kW) |
| `layout_mode` | `radial` | Diagram layout: `radial` (classic circular ring around House) or `horizontal` (widescreen left-to-right tree with curved S-wires and leftward Inverter branches — ideal for 16:9 wall tablets & monitors) |
| `fit_screen` | `true` | Automatically scale the diagram to fit both card width and available screen height (prevents vertical scrolling on wall tablets, kiosks, and monitors) |
| `max_height` | `0` | Optional fixed maximum diagram height in pixels (`0` = automatic screen fit when `fit_screen: true`) |
| `max_scale` | `3` | How far the card may enlarge on a wide card. The whole layout keeps its proportions. `1` = never enlarge beyond the natural size |
| `grid_history` | `true` | Click the pylon to open a pop-up with a start and end date/time, a line chart of the grid power and the total energy imported and exported. `false` opens the sensor's details instead |
| `battery_name` | | Optional name shown on the battery (with several batteries the default is "Battery 1", "Battery 2"...) |
| `batteries` | | Up to two more batteries (see [Several batteries](#several-batteries)), each with `name`, `charge`, `discharge`, `soc` and `inverter_limit` |
| `battery_scale` | `large` | `tiny` (about the size of the pylon; power and state of charge underneath, like the grid reading; with several batteries it becomes `small`), `small` (as wide as a load circle), `medium` or `large` |
| `house_position` | `grid` | `grid`: the house sits level with the grid pylon. `auto`: the house moves up or down so the card is as short as possible (the grid wire may tilt) |
| `column_order` | auto | Left column, top to bottom: any order of `solar`, `battery`, `grid` (list or comma-separated). Default `solar, battery, grid` with `solar_battery`, else `solar, grid, battery`. Cables between parts that are not neighbours run down the left of the column |
| `inverter` | `false` | Optional: show a **Hybrid Inverter** node between Grid / Solar / Battery and the House (automatically enabled if `inverter_power` is set) |
| `inverter_power` | | Optional inverter power sensor (W). If omitted while `inverter: true`, the inverter readout is automatically calculated from house load |
| `inverter_name` | translated | Optional label for the inverter node |
| `inverter_extra` | | Optional second sensor shown in a small circle on the inverter (e.g. inverter temperature or efficiency) |
| `inverter_limit` | `11000` | W at which the battery and inverter outlines turn red (`battery_max_power` still works) |
| `fuse_rating` | `100` | Incoming fuse (A); pylon turns yellow/amber/red/purple at 30/60/75/85 % |
| `grid_bands` | | Explicit `[[amps, colour], ...]` overriding the fuse-based bands |
| `device_glow_max` | `2000` | W at which a device's glow is strongest |
| `devices` | `[]` | Entity ids (or virtual `panel:<id>` boxes) or `{entity, name, icon, panel, ev_charger, color, source: house\|inverter\|grid, always_show, extra, parent, enabled}`. `panel: true` renders a sleek breaker-box panel; virtual `panel:*` boxes auto-sum their nested devices; `source: inverter` branches directly off the Hybrid Inverter and deducts its power from House load; `parent` nests a device/panel underneath another |
| `subdevice_display` | `always` | How nested sub-devices are displayed: `always` (connected branches on the card), `inline` (click parent to fan out in place), or `popup` (click parent to open a panel) |
| `subdevice_other` | `true` | Show the unmeasured remainder under a parent device (`parent W - sum(direct children W)`) as a dashed "Other" sub-node while above `hide_below` |
| `auto_discover` | `false` | Also show power-class sensors that are drawing power |
| `unknown` | `false` | Show an "Unknown" load: the house load minus every included device (idle and hidden ones count too; grid-fed loads are not part of it). Shown while above `hide_below`. Not shown when negative |
| `unknown_name` / `unknown_color` | translated / `#9e9e9e` | Its name and colour |
| `exclude` | `[]` | Filter for auto discovery. In the editor, type words separated by commas ("Leave out devices with these words in their name"): any discovered sensor whose name or id contains one is left out, whatever the case. An `exclude` entry that is a full entity id (what the editor writes) matches only that sensor; any other text matches part of an entity id or name. |
| `auto_hold` | `120` | Seconds a ring device stays visible after going idle |
| `slot_hold_minutes` | `30` | Minutes an idle ring device keeps its position. After that its spot is released and the others close up (same order, same colours) |
| `labels` | | Override text: `house`, `grid`, `battery`, `solar`, `to_house`, `to_battery`, `unknown`, `low_demand`. Defaults follow the Home Assistant language (en, tr, fr, de, es, nl, it, pt) |
| `hide_below` | `5` | Ring loads only: W below which a load counts as idle (its wire stops and it auto-hides) |
| `flow_min` | `5` | W below which the grid, battery and solar wires and readouts count as idle |
| `grouping` | `false` | Gather loads into groups by area or label. Each group is one node showing the combined power; click it to see its members |
| `group_by` | `area` | `area` (the entity's area, else its device's) or `label` (several labels: the first alphabetically, or the first listed in `group_labels`) |
| `group_labels` | | With `group_by: label`, only use these labels (ids or names) |
| `group_expand` | `popup` | `popup`: a panel over the card lists every member. `inline`: the members appear as nodes wired to the group |
| `group_timeout` | `20` | Seconds before an opened group closes itself. `0` keeps it open until you click the group (or the dimmed background) again |
| `group_ungrouped` | `ring` | Loads with no area or label: `ring` leaves them as they are, `other` collects them into an "Other" group |
| `group_min` | `2` | A group needs at least this many loads, otherwise they stay individual |
| `speed` / `pulse_spacing` | `1` / `26` | Pulse speed multiplier / spacing (px) |
| `colors` | | `grid`, `battery`, `solar`, `charge_shimmer`, `battery_fill` |

Devices not marked `source: grid` or `always_show` hide automatically when idle.

### Extra readings

Give a device an `extra` sensor and a small circle appears on its node, by default on the side opposite the incoming cable (it moves round the node to a free spot if that would overlap a neighbour or leave the card), showing a second number, for example the car's state of charge:

```yaml
devices:
  - entity: sensor.ev_charger_power
    name: Car
    source: grid
    extra: sensor.car_battery_level   # shown as 20%
```

The same works on the other elements of the card: `grid_extra` (pylon), `solar_extra` (solar panel), `house_extra` (house), `battery_extra` (battery 1) and `extra:` on each entry of `batteries:`, for example the grid voltage, panel irradiance, indoor humidity or battery temperature:

```yaml
grid_extra: sensor.grid_voltage
battery_extra: sensor.battery_temperature
batteries:
  - name: Loft battery
    charge: sensor.loft_charge
    extra: sensor.loft_battery_temperature
```

Each circle starts on the side away from the element's cable (the pylon, panel and house to the left, batteries to the lower right) and moves to a free spot if needed. `extra_size: large` makes the text 2 px bigger. Groups don't have an extra reading.

The circle only exists when `extra` is set. It shows the sensor's value with its unit (`%` or a short unit like `°C`), a dash while the sensor is unknown or unavailable, and tapping it opens that sensor's details. It applies to single devices (not groups) and is set per device in the Devices tab of the visual editor.

## Groups

With `grouping: true` loads are collected by Home Assistant area (default) or label. A group node has a double border and a
count badge; its reading is the sum of its members. Click it to open the members: with `group_expand: popup` a panel lists
all of them (idle ones dimmed), with `inline` they fan out around the group, wired to it. A thin bar across the top shows the
time left before it closes itself (`group_timeout`); hovering or clicking a member restarts it. Grid-fed (`source: grid`)
loads are never grouped.

![Grouped loads with the Kitchen group opened](images/grouping.png)

Loads below `hide_below` are not listed individually when a group opens (with at least two of them; a single one is shown as it is). They sit behind one **Low demand** tile that shows how many
they are and their combined power. Click it to expand them the same way (a panel with a back arrow, or a second fan of nodes
in `inline` mode); click it again to fold them away. A load moves between the tile and the list as it crosses the threshold. A group is shown while any member is active and keeps its ring position like any other load.

## Licence & Attribution

MIT License. Based on open-source work under the MIT License (`LICENSE`).

## How power is shown

The house hub is supplied by the grid, the battery and (if configured) solar. The car charger and other `source: grid`
devices and battery charging come straight off the grid. House load = grid - grid-fed loads - battery charge + solar +
battery discharge. Set the battery charge sensor to the battery's total charge power; anything `solar_battery` supplies
is taken off the grid share of that charge.

## Layout

By default the house sits level with the grid pylon. With `house_position: auto` the house moves up or down until the
left column (solar, battery, grid and any grid-fed loads) and the ring of loads overlap best, so the card is as short
as possible; the grid wire only tilts when that saves height. Either way the column sits far enough left that the grid
and battery wires stay shallow. `column_order` sets the column's order, and `battery_scale: tiny` shrinks the battery to
about the size of the pylon. All three are in the visual editor (Display tab, and Battery size on the Power tab).

`column_order` works with several batteries too: the row of batteries is one block in the column, with a bus above and
below it. Cables from a neighbouring block join the bus on that side; cables from a block that is not a neighbour run down
the left lane to the end of the bus on their side. The cable to the house leaves from the bus nearer the hub. `tiny` is for
a single battery; with several it is drawn as `small`. On a very narrow card (about 380 px or less) the orders that put solar
in the middle of the column (`battery, solar, grid` and `grid, solar, battery`) can run slightly past the edge.

## Ring positions and capacity

The ring holds up to 19 loads (7 inner, 12 outer). Each load keeps its position and colour; when one goes idle its spot is
held for `slot_hold_minutes` before the ring closes up. If more loads are active than fit, the ones with the highest
recent average power (the last ~5 minutes) keep their own nodes and the rest gather into one **Other** node showing how many
there are and their combined power. Click it to open a pop-up listing them. A load that is clearly busier takes a spot from
the quietest one, which moves into Other. Loads that are always shown or fed from grid directly are never moved. Positions
are remembered while the page is open, not across reloads. (`max_auto` has been removed; it is ignored if still in your YAML.)

In sections dashboards the card now defaults to full width.
