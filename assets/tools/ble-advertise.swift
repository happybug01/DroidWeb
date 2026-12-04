// DroidWeb — annonce Bluetooth LE (peripheral) du Mac pour l'appairage.
// Usage : ble-advertise <payload.json>
// payload.json = {"ip":"192.168.1.60","port":8001,"name":"Mac de Vic","internet":false}
// Le fichier est relu toutes les 2 s (l'IP peut changer). Annonce : service UUID 16-bit 0xFE44,
// service data binaire : 'D','W', version(3), ip(4), port(2 BE), flags(1: bit0=internet), name(utf8, max 14 octets).
import CoreBluetooth
import Foundation

let args = CommandLine.arguments
guard args.count >= 2 else {
    FileHandle.standardError.write(Data("usage: ble-advertise <payload.json>\n".utf8))
    exit(1)
}
let payloadPath = args[1]
let serviceUUID = CBUUID(nsuuid: UUID(uuidString: "0000FE44-0000-1000-8000-00805F9B34FB")!)

func buildAdvData() -> [String: Any] {
    var data = Data()
    data.append(0x44); data.append(0x57); data.append(3) // 'D','W', v3
    var ipBytes: [UInt8] = [127, 0, 0, 1]
    var port = 8001
    var internet: UInt8 = 0
    var name = "DroidWeb"
    if let d = try? Data(contentsOf: URL(fileURLWithPath: payloadPath)),
       let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
        if let ip = j["ip"] as? String {
            let parts = ip.split(separator: ".").compactMap { UInt8($0) }
            if parts.count == 4 { ipBytes = parts }
        }
        if let p = j["port"] as? Int { port = p }
        if (j["internet"] as? Bool) == true { internet = 1 }
        if let n = j["name"] as? String, !n.isEmpty { name = n }
    }
    data.append(contentsOf: ipBytes)
    data.append(UInt8((port >> 8) & 0xFF)); data.append(UInt8(port & 0xFF))
    data.append(internet)
    data.append(Data(name.utf8.prefix(max(0, 24 - 10))))
    // manufacturer data : company ID 0xFFFF (test) + payload (plus fiable que ServiceData, bug de pontage CBUUID)
    var md = Data([0xFF, 0xFF])
    md.append(data)
    FileHandle.standardError.write(Data("[ble-advertise] paquet manufacturerData = \(md.map { String(format: "%02x", $0) }.joined(separator: " ")) (\(md.count) octets)\n".utf8))
    return [
        CBAdvertisementDataServiceUUIDsKey: [serviceUUID],
        CBAdvertisementDataManufacturerDataKey: md,
    ]
}

final class AdvDelegate: NSObject, CBPeripheralManagerDelegate {
    var pm: CBPeripheralManager!
    override init() { super.init() }
    func start() {
        pm = CBPeripheralManager(delegate: self, queue: nil)
    }
    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        if peripheral.state == .poweredOn {
            peripheral.startAdvertising(buildAdvData())
            FileHandle.standardError.write(Data("[ble-advertise] annonce active\n".utf8))
            Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { _ in
                peripheral.stopAdvertising()
                peripheral.startAdvertising(buildAdvData())
            }
        } else {
            FileHandle.standardError.write(Data("[ble-advertise] état BLE: \(peripheral.state.rawValue)\n".utf8))
        }
    }
}

let _ = buildAdvData() // log du paquet au démarrage
let delegate = AdvDelegate()
delegate.start()
RunLoop.main.run()
