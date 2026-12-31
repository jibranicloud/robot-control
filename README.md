# Robot Control Dashboard

Responsive browser dashboard for the Keyestudio robot.

## Open locally
Open `index.html` in a browser for the interface preview. For browser hardware APIs, serve it from localhost:
- In VS Code, install Live Server and choose **Open with Live Server**.
- Or run `python3 -m http.server 8000` in this folder and open `http://localhost:8000`.

## Connection limitations
- USB serial: desktop Chrome/Edge, using a USB data cable and Web Serial.
- Bluetooth LE: requires a BLE module exposing the Nordic UART Service (NUS) UUIDs used in `script.js`.
- Classic Bluetooth SPP modules (such as many HC-05/HC-06 boards) are not directly accessible from iPhone Safari or ordinary browser Web Bluetooth.
- iPhone Safari does not support Web Bluetooth. Therefore the current page's BLE button will not connect from iPhone Safari. A supported BLE-to-web bridge or a different communication route is needed for iPhone browser control.

## Commands
F, B, L, R, S, X, Y, U, a, d. These follow the command assumptions from the current Arduino sketch. Verify the actual app/module command mapping before operating motors.

## Safety
Test with wheels lifted first. The dashboard sends Stop when a held drive button is released or the browser loses focus.
