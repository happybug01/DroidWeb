// Outil de test : scanne BLE et affiche les annonces du service 0xFE44 (DroidWeb).
import CoreBluetooth
import Foundation

let serviceUUID = CBUUID(nsuuid: UUID(uuidString: "0000FE44-0000-1000-8000-00805F9B34FB")!)
final class ScanDelegate: NSObject, CBCentralManagerDelegate {
    var cm: CBCentralManager!
    override init() { super.init() }
    func start() { cm = CBCentralManager(delegate: self, queue: nil) }
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn {
            cm.scanForPeripherals(withServices: [serviceUUID], options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
            FileHandle.standardError.write(Data("[ble-scan] scan actif\n".utf8))
            DispatchQueue.main.asyncAfter(deadline: .now() + 12) { exit(0) }
        }
    }
    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String : Any], rssi RSSI: NSNumber) {
        let sd = advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data]
        let data = sd?[serviceUUID]
        FileHandle.standardError.write(Data("[ble-scan] VU \(peripheral.identifier) rssi=\(RSSI) data=\(data?.map { String(format: "%02x", $0) }.joined(separator: " ") ?? "nil")\n".utf8))
    }
}
let d = ScanDelegate(); d.start()
RunLoop.main.run()
