# Arduino Lab

Web apps that talk to an Arduino. The page is hosted on GitHub Pages; the
browser talks to the board over USB with the
[Web Serial API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API).

## Getting started

1. **Flash the board.** Open `firmware/arduino-lab/arduino-lab.ino` in the
   Arduino IDE, choose *Arduino Uno* and the right port, and click *Upload*.
2. **Close the Serial Monitor** in the IDE. Only one program can use the port
   at a time.
3. **Open the web app** in Chrome or Edge on the computer the Uno is plugged
   into, click *Anslut* and pick the board.

You can then switch the built-in LED (pin 13) and watch analog input A0 live.

**Push button (optional):** connect a push button between pin 2 and GND. No
resistor is needed; the sketch uses the board's internal pull-up. Each press
toggles the LED, and the web app follows along.

**Dimmable LED (optional):** connect pin 9 → a 220–1000 Ω resistor → the
LED's long leg (anode), and the LED's short leg (cathode) → GND. Pin 9 is a
PWM pin, so the slider in the web app sets its brightness.

![Dimmable LED wiring: pin 9 to a resistor to the LED's long leg, short leg to GND](docs/wiring-led.svg)

**Weather light (optional):** a green LED on pin 10 and a red LED on pin 11,
each with its own 220–1000 Ω resistor to GND, wired like the dimmable LED.
The web app fetches a TAF from [aviationweather.gov](https://aviationweather.gov/data/api/)
and checks the chosen time window against your minimums (ceiling,
visibility, wind including gusts):

- **green**: every forecast period is within the minimums
- **yellow** (both LEDs): only TEMPO or PROB groups are below them
- **red**: the prevailing forecast (base, FM, BECMG) is below them, or it
  forecasts thunderstorms, freezing precipitation, hail, funnel clouds,
  squalls or CB

During a BECMG change both the old and the new conditions count. The logic
lives in `taf.js` and is covered by `node --test tests/*.test.mjs`. This is a
hobby project and no substitute for an official weather briefing.

![Push button wiring: pin 2 to one corner leg, GND to the opposite corner](docs/wiring-button.svg)
With nothing connected, A0 floats and shows noise; wire a potentiometer
between 5V, A0 and GND to control it.

## Protocol

Plain text lines at 115200 baud, terminated by `\n`.

| Direction | Line | Meaning |
|---|---|---|
| board → app | `HELLO arduino-lab <version>` | sent once at startup |
| board → app | `A0 <0-1023>` | analog reading, every `RATE` ms |
| board → app | `LED <0\|1>` | LED state, after every change or `LED` command |
| board → app | `BTN <0\|1>` | push button released or pressed |
| board → app | `PWM <0-255>` | brightness of the external LED on pin 9 |
| board → app | `WX <0\|G\|Y\|R>` | weather light: off, green, yellow, red |
| board → app | `RATE <ms>` | current telemetry interval |
| board → app | `PONG` | reply to `PING` |
| board → app | `ERR <message>` | command not understood |
| app → board | `LED 1` / `LED 0` / `LED ?` | switch the LED or ask for its state |
| app → board | `PWM <0-255>` / `PWM ?` | dim the external LED or ask for its brightness |
| app → board | `WX 0` / `G` / `Y` / `R` / `?` | set or ask for the weather light |
| app → board | `RATE <ms>` | telemetry interval, `0` = off, otherwise 20–5000 |
| app → board | `PING` | check that the board answers |

## Layout

| Path | What |
|---|---|
| `index.html`, `style.css`, `app.js` | the web app (no build step) |
| `serial-transport.js` | USB transport; swap it for a WiFi/MQTT one later |
| `taf.js`, `weather.js` | TAF parsing and evaluation, and the weather card |
| `tests/` | unit tests for `taf.js` (`node --test tests/*.test.mjs`) |
| `firmware/arduino-lab/` | the Arduino sketch |

## Limitations and next step

Web Serial only works in Chromium browsers on the computer the board is
plugged into. To reach the board from anywhere (phone included), the next
step is a WiFi board such as an ESP32 talking MQTT, with a second transport
class that keeps the same line protocol.

This repository is public: never commit WiFi passwords, MQTT credentials or
other keys.
