# Energy Hub Card

A Home Assistant Lovelace card that shows your whole house as a hub with every load around it, and animated pulses
running along each wire at a speed that follows the power flowing.

![Preview with solar feeding the battery](images/preview.png)

Without `solar_battery` the layout puts the car charger above the pylon and the battery at the bottom:

![Preview without solar_battery](images/preview-no-solar-battery.png)

- Pylon for the grid, tall battery graphic (fill follows state of charge, purple shimmer while charging, outline glows
  green to red as discharge approaches the inverter limit)
- Optional solar panel icon: the sun, rays and panel cells light up in proportion to total output, with a cable to the house and (optionally) one straight to the battery, each with its own reading
- Grid-fed loads such as an EV charger sit above the pylon, fed from the grid rather than the battery
- Up to 19 loads in two rings around the house; outer connectors fork into two curves as the count grows
- Ring loads auto-hide when idle; each device keeps its colour; glow grows with power

## Install

### HACS / Home Assistant Marketplace (custom repository)
1. Open HACS (or the Marketplace, on 2026.11+) and add `https://github.com/jontntam-creator/energy-hub-card` as a
   **custom repository**, category **Dashboard**. (You may need to connect a GitHub account to add custom repositories.)
2. Install **Energy Hub Card** and reload the browser.

### Manual
Copy `energy-hub-card.js` to `/config/www/` and add a dashboard resource:
`/local/energy-hub-card.js` (type **JavaScript module**). Add `?v=2` etc. to the URL when you update it.

See [`example-dashboard.yaml`](example-dashboard.yaml) for a fuller, commented config.

## Configuring

Add the card from the dashboard editor and use the visual editor for sensors, solar, battery limits and the device list
(add, remove, reorder, mark as grid-fed or always-shown). Colours and `exclude` are YAML-only.

## Example

```yaml
type: custom:energy-hub-card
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
| `battery_scale` | `large` | `small` (as wide as a load circle), `medium` or `large` |
| `inverter_limit` | `11000` | W at which the battery outline is fully red (`battery_max_power` still works) |
| `fuse_rating` | `100` | Incoming fuse (A); pylon turns yellow/amber/red/purple at 30/60/75/85 % |
| `grid_bands` | | Explicit `[[amps, colour], ...]` overriding the fuse-based bands |
| `device_glow_max` | `2000` | W at which a device's glow is strongest |
| `devices` | `[]` | Entity ids or `{entity, name, icon, color, source: grid, always_show}` |
| `auto_discover` | `false` | Also show power-class sensors that are drawing power |
| `exclude` / `max_auto` | `[]` / `6` | Filters for auto discovery |
| `auto_hold` | `120` | Seconds a ring device stays visible after going idle |
| `slot_hold_minutes` | `30` | Minutes an idle ring device keeps its position. After that its spot is released and the others close up (same order, same colours) |
| `labels` | | Override text: `house`, `grid`, `battery`, `solar`, `to_house`, `to_battery`. Defaults follow the Home Assistant language (en, fr, de, es, nl, it, pt; machine-written) |
| `hide_below` | `5` | Ring loads only: W below which a load counts as idle (its wire stops and it auto-hides) |
| `flow_min` | `5` | W below which the grid, battery and solar wires and readouts count as idle |
| `speed` / `pulse_spacing` | `1` / `26` | Pulse speed multiplier / spacing (px) |
| `colors` | | `grid`, `battery`, `solar`, `charge_shimmer`, `battery_fill` |

Devices not marked `source: grid` or `always_show` hide automatically when idle.

## Licence
MIT

## How power is shown

The house hub is supplied by the grid, the battery and (if configured) solar. The car charger and other `source: grid`
devices and battery charging come straight off the grid. House load = grid - grid-fed loads - battery charge + solar +
battery discharge. Set the battery charge sensor to the battery's total charge power; anything `solar_battery` supplies
is taken off the grid share of that charge.

## Ring positions and capacity

The ring holds up to 19 loads (7 inner, 12 outer). Each load keeps its position and colour; when one goes idle its spot is
held for `slot_hold_minutes` before the ring closes up. If more loads are active than fit, the ones with the highest
recent average power get the spots (and, when first placed, the inner ring). Positions are remembered while the page is
open, not across reloads. Raise `max_auto` if you use `auto_discover` with many sensors.

In sections dashboards the card now defaults to full width.
