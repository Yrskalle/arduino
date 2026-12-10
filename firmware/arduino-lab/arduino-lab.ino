// arduino-lab firmware for Arduino Uno.
//
// Talks a simple line-based text protocol over USB serial (115200 baud,
// lines end with '\n'). The same protocol can later be carried over WiFi
// (for example MQTT on an ESP32) without changing the web app's logic.
//
// Board -> web app:
//   HELLO arduino-lab <version>   sent once at startup
//   A0 <0-1023>                   analog reading, every RATE milliseconds
//   LED <0|1>                     LED state, after every change or LED command
//   BTN <0|1>                     push button released (0) or pressed (1)
//   PWM <0-255>                   brightness of the external LED on pin 9
//   WX <0|G|Y|R>                  weather light: off, green, yellow (both), red
//   RATE <ms>                     current telemetry interval
//   PONG                          reply to PING
//   ERR <message>                 the command was not understood
//
// Web app -> board:
//   LED 1 | LED 0 | LED ?         switch the built-in LED (pin 13) or ask for its state
//   PWM <0-255> | PWM ?           set or ask for the external LED's brightness
//   WX 0 | WX G | WX Y | WX R | WX ?  set or ask for the weather light
//   RATE <ms>                     telemetry interval, 0 = off, otherwise 20-5000
//   PING                          check that the board answers
//
// Wiring: a push button between pin 2 and GND (no resistor needed, the
// internal pull-up is used). Each press toggles the LED.
// An external LED with a 220-1000 ohm series resistor between pin 9 and
// GND. Pin 9 supports PWM, so its brightness can be dimmed.
// Weather light: a green LED on pin 10 and a red LED on pin 11, each with
// its own 220-1000 ohm resistor to GND. Yellow lights both.

#include <stdlib.h>
#include <string.h>

const char FIRMWARE_VERSION[] = "4";
const long BAUD_RATE = 115200;
const uint8_t LED_PIN = LED_BUILTIN;
const uint8_t SENSOR_PIN = A0;
const uint8_t BUTTON_PIN = 2;
const uint8_t PWM_LED_PIN = 9;  // must be a PWM pin (3, 5, 6, 9, 10 or 11 on the Uno)
const uint8_t WX_GREEN_PIN = 10;
const uint8_t WX_RED_PIN = 11;
const unsigned long DEBOUNCE_MS = 30;

const uint8_t MAX_LINE = 32;
char lineBuffer[MAX_LINE + 1];
uint8_t lineLength = 0;
bool lineOverflow = false;

bool ledOn = false;
uint8_t pwmLevel = 0;  // 0 = off, 255 = full brightness
char wxState = '0';    // '0' off, 'G' green, 'Y' yellow, 'R' red
unsigned long telemetryIntervalMs = 200;
unsigned long lastTelemetryMs = 0;

bool buttonPressed = false;         // debounced state
bool lastButtonReading = false;     // raw state from the previous loop
unsigned long buttonChangedMs = 0;  // when the raw state last changed

void reportLed() {
  Serial.print(F("LED "));
  Serial.println(ledOn ? 1 : 0);
}

void setLed(bool on) {
  ledOn = on;
  digitalWrite(LED_PIN, ledOn ? HIGH : LOW);
  reportLed();
}

void reportPwm() {
  Serial.print(F("PWM "));
  Serial.println(pwmLevel);
}

void reportWx() {
  Serial.print(F("WX "));
  Serial.println(wxState);
}

void setWx(char state) {
  wxState = state;
  digitalWrite(WX_GREEN_PIN, (state == 'G' || state == 'Y') ? HIGH : LOW);
  digitalWrite(WX_RED_PIN, (state == 'R' || state == 'Y') ? HIGH : LOW);
  reportWx();
}

void reportButton() {
  Serial.print(F("BTN "));
  Serial.println(buttonPressed ? 1 : 0);
}

void reportRate() {
  Serial.print(F("RATE "));
  Serial.println(telemetryIntervalMs);
}

void handleCommand(char *line) {
  char *command = strtok(line, " ");
  char *argument = strtok(NULL, " ");
  if (command == NULL) {
    return;
  }

  if (strcmp(command, "PING") == 0) {
    Serial.println(F("PONG"));
  } else if (strcmp(command, "LED") == 0) {
    if (argument != NULL && strcmp(argument, "1") == 0) {
      setLed(true);
    } else if (argument != NULL && strcmp(argument, "0") == 0) {
      setLed(false);
    } else if (argument != NULL && strcmp(argument, "?") == 0) {
      reportLed();
    } else {
      Serial.println(F("ERR LED expects 1, 0 or ?"));
    }
  } else if (strcmp(command, "PWM") == 0) {
    if (argument != NULL && strcmp(argument, "?") == 0) {
      reportPwm();
      return;
    }
    char *end = NULL;
    long value = argument != NULL ? strtol(argument, &end, 10) : -1;
    if (argument == NULL || *end != '\0' || value < 0 || value > 255) {
      Serial.println(F("ERR PWM expects 0-255 or ?"));
      return;
    }
    pwmLevel = (uint8_t)value;
    analogWrite(PWM_LED_PIN, pwmLevel);
    reportPwm();
  } else if (strcmp(command, "WX") == 0) {
    if (argument != NULL && strlen(argument) == 1 && strchr("0GYR", argument[0]) != NULL) {
      setWx(argument[0]);
    } else if (argument != NULL && strcmp(argument, "?") == 0) {
      reportWx();
    } else {
      Serial.println(F("ERR WX expects 0, G, Y, R or ?"));
    }
  } else if (strcmp(command, "RATE") == 0) {
    if (argument == NULL) {
      reportRate();
      return;
    }
    long value = atol(argument);
    if (value != 0 && (value < 20 || value > 5000)) {
      Serial.println(F("ERR RATE expects 0 or 20-5000"));
      return;
    }
    telemetryIntervalMs = (unsigned long)value;
    reportRate();
  } else {
    Serial.print(F("ERR unknown command "));
    Serial.println(command);
  }
}

void readSerial() {
  while (Serial.available() > 0) {
    char c = (char)Serial.read();
    if (c == '\r') {
      continue;
    }
    if (c == '\n') {
      if (lineOverflow) {
        Serial.println(F("ERR line too long"));
      } else {
        lineBuffer[lineLength] = '\0';
        handleCommand(lineBuffer);
      }
      lineLength = 0;
      lineOverflow = false;
    } else if (lineLength < MAX_LINE) {
      lineBuffer[lineLength++] = c;
    } else {
      lineOverflow = true;
    }
  }
}

// A press pulls the pin to GND, so LOW means pressed. The raw reading has
// to stay the same for DEBOUNCE_MS before it counts, because the metal
// contacts bounce for a few milliseconds.
void readButton() {
  bool reading = digitalRead(BUTTON_PIN) == LOW;
  unsigned long now = millis();
  if (reading != lastButtonReading) {
    lastButtonReading = reading;
    buttonChangedMs = now;
  }
  if (reading != buttonPressed && now - buttonChangedMs >= DEBOUNCE_MS) {
    buttonPressed = reading;
    reportButton();
    if (buttonPressed) {
      setLed(!ledOn);
    }
  }
}

void sendTelemetry() {
  if (telemetryIntervalMs == 0) {
    return;
  }
  unsigned long now = millis();
  if (now - lastTelemetryMs >= telemetryIntervalMs) {
    lastTelemetryMs = now;
    Serial.print(F("A0 "));
    Serial.println(analogRead(SENSOR_PIN));
  }
}

void setup() {
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);
  pinMode(BUTTON_PIN, INPUT_PULLUP);
  pinMode(PWM_LED_PIN, OUTPUT);
  analogWrite(PWM_LED_PIN, 0);
  pinMode(WX_GREEN_PIN, OUTPUT);
  pinMode(WX_RED_PIN, OUTPUT);
  digitalWrite(WX_GREEN_PIN, LOW);
  digitalWrite(WX_RED_PIN, LOW);
  Serial.begin(BAUD_RATE);
  Serial.print(F("HELLO arduino-lab "));
  Serial.println(FIRMWARE_VERSION);
  reportLed();
  reportButton();
  reportPwm();
  reportWx();
  reportRate();
}

void loop() {
  readSerial();
  readButton();
  sendTelemetry();
}
