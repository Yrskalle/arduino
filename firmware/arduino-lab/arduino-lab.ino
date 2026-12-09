// arduino-lab firmware for Arduino Uno.
//
// Talks a simple line-based text protocol over USB serial (115200 baud,
// lines end with '\n'). The same protocol can later be carried over WiFi
// (for example MQTT on an ESP32) without changing the web app's logic.
//
// Board -> web app:
//   HELLO arduino-lab <version>   sent once at startup
//   A0 <0-1023>                   analog reading, every RATE milliseconds
//   LED <0|1>                     LED state, after every LED command
//   RATE <ms>                     current telemetry interval
//   PONG                          reply to PING
//   ERR <message>                 the command was not understood
//
// Web app -> board:
//   LED 1 | LED 0 | LED ?         switch the built-in LED (pin 13) or ask for its state
//   RATE <ms>                     telemetry interval, 0 = off, otherwise 20-5000
//   PING                          check that the board answers

#include <stdlib.h>
#include <string.h>

const char FIRMWARE_VERSION[] = "1";
const long BAUD_RATE = 115200;
const uint8_t LED_PIN = LED_BUILTIN;
const uint8_t SENSOR_PIN = A0;

const uint8_t MAX_LINE = 32;
char lineBuffer[MAX_LINE + 1];
uint8_t lineLength = 0;
bool lineOverflow = false;

bool ledOn = false;
unsigned long telemetryIntervalMs = 200;
unsigned long lastTelemetryMs = 0;

void reportLed() {
  Serial.print(F("LED "));
  Serial.println(ledOn ? 1 : 0);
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
      ledOn = true;
    } else if (argument != NULL && strcmp(argument, "0") == 0) {
      ledOn = false;
    } else if (argument == NULL || strcmp(argument, "?") != 0) {
      Serial.println(F("ERR LED expects 1, 0 or ?"));
      return;
    }
    digitalWrite(LED_PIN, ledOn ? HIGH : LOW);
    reportLed();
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
  Serial.begin(BAUD_RATE);
  Serial.print(F("HELLO arduino-lab "));
  Serial.println(FIRMWARE_VERSION);
  reportLed();
  reportRate();
}

void loop() {
  readSerial();
  sendTelemetry();
}
