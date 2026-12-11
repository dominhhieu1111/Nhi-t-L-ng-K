#define TRIG_PIN 18
#define ECHO_PIN 19

const unsigned long ECHO_TIMEOUT_US = 30000;

void setup() {
  Serial.begin(115200);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);

  digitalWrite(TRIG_PIN, LOW);
  delay(500);

  Serial.println("=== TEST RCWL-9610A (TRIG: 18, ECHO: 19) ===");
}

void loop() {
  if (digitalRead(ECHO_PIN) == HIGH) {
    Serial.println("[LOI] Chan ECHO (GPIO 19) dang bi treo HIGH!");
    delay(500);
    return;
  }

  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(5);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(20); // Tăng nhẹ lên 20us cho ổn định
  digitalWrite(TRIG_PIN, LOW);

  unsigned long duration = pulseIn(ECHO_PIN, HIGH, ECHO_TIMEOUT_US);

  if (duration == 0) {
    Serial.println("[TIMEOUT] Khong co xung ECHO!");
  } else {
    float distanceCm = (duration * 0.0343) / 2.0;
    Serial.print("Pulse: ");
    Serial.print(duration);
    Serial.print(" us | Khoang cach: ");
    Serial.print(distanceCm, 1);
    Serial.println(" cm -> [OK]");
  }

  delay(200);
}