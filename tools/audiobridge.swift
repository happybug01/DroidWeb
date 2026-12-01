// audiobridge — pont audio DroidWeb (macOS, CoreAudio)
// Usage:
//   audiobridge list                          → liste les périphériques audio (JSON-ish)
//   audiobridge switch-out "<nom>"            → définit la sortie par défaut
//   audiobridge switch-in "<nom>"             → définit l'entrée par défaut
//   audiobridge cap "<nom>"                   → capture l'entrée du device, PCM s16le 48kHz mono sur stdout
//   audiobridge play "<nom>"                  → lit du PCM s16le 48kHz mono sur stdin, le joue sur le device
import CoreAudio
import Foundation

let RATE = 48000.0
var gChannels = 2
var gIsFloat = false
var gBytesPerSample = 2

func findDevice(named name: String) -> AudioObjectID? {
    var size = UInt32(0)
    var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size)
    let count = Int(size) / Int(MemoryLayout<AudioDeviceID>.size)
    var devs = [AudioDeviceID](repeating: 0, count: count)
    AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &devs)
    for d in devs {
        var nameAddr = AudioObjectPropertyAddress(mSelector: kAudioObjectPropertyName, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var cfName: CFString? = nil
        var nsize = UInt32(MemoryLayout<CFString>.size)
        let st = AudioObjectGetPropertyData(d, &nameAddr, 0, nil, &nsize, &cfName)
        if st == noErr, let n = cfName as String?, n.lowercased().contains(name.lowercased()) {
            return d
        }
    }
    return nil
}

func deviceName(_ d: AudioDeviceID) -> String {
    var nameAddr = AudioObjectPropertyAddress(mSelector: kAudioObjectPropertyName, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var cfName: CFString? = nil
    var nsize = UInt32(MemoryLayout<CFString>.size)
    AudioObjectGetPropertyData(d, &nameAddr, 0, nil, &nsize, &cfName)
    return (cfName as String?) ?? "?"
}

func list() {
    var size = UInt32(0)
    var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size)
    let count = Int(size) / Int(MemoryLayout<AudioDeviceID>.size)
    var devs = [AudioDeviceID](repeating: 0, count: count)
    AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &devs)
    for d in devs { print("\(d) | \(deviceName(d))") }
}

func setDefault(device: AudioObjectID, selector: AudioObjectPropertySelector) {
    var addr = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var d = device
    let st = AudioObjectSetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, UInt32(MemoryLayout<AudioDeviceID>.size), &d)
    if st != noErr { FileHandle.standardError.write("setDefault error \(st)\n".data(using: .utf8)!) ; exit(1) }
}

func sampleFormat() -> AudioStreamBasicDescription {
    var fmt = AudioStreamBasicDescription()
    fmt.mSampleRate = RATE
    fmt.mFormatID = kAudioFormatLinearPCM
    fmt.mFormatFlags = kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked
    fmt.mBitsPerChannel = 16
    fmt.mChannelsPerFrame = 1
    fmt.mBytesPerFrame = 2
    fmt.mFramesPerPacket = 1
    fmt.mBytesPerPacket = 2
    return fmt
}

var ring = [Int16](repeating: 0, count: 48000) // 1s ring for play
var ringRead = 0
var ringWrite = 0
var ringCount = 0
let ringLock = NSLock()
let stdinQueue = DispatchQueue(label: "stdin")

func play(named name: String) {
    guard let dev = findDevice(named: name) else { FileHandle.standardError.write("device introuvable: \(name)\n".data(using: .utf8)!); exit(1) }
    var fmt = sampleFormat()
    var renderProc: AudioDeviceIOProcID? = nil
    let cb: AudioDeviceIOProc = { (_ inDevice: AudioDeviceID, _ inNow: UnsafePointer<AudioTimeStamp>, _ inInputData: UnsafePointer<AudioBufferList>, _ inInputTime: UnsafePointer<AudioTimeStamp>, _ outOutputData: UnsafeMutablePointer<AudioBufferList>, _ inOutputTime: UnsafePointer<AudioTimeStamp>, _ inHostTime: UnsafeMutableRawPointer?) -> OSStatus in
        let out = outOutputData
        let fmtPtr = out.pointee.mBuffers.mData?.assumingMemoryBound(to: Int16.self)
        let frames = Int(out.pointee.mBuffers.mDataByteSize) / 2
        ringLock.lock()
        for i in 0..<frames {
            if ringCount > 0 {
                fmtPtr?[i] = ring[ringRead]
                ringRead = (ringRead + 1) % ring.count
                ringCount -= 1
            } else {
                fmtPtr?[i] = 0
            }
        }
        ringLock.unlock()
        return noErr
    }
    AudioDeviceCreateIOProcID(dev, cb, nil, &renderProc)
    var addr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreamFormat, mScope: kAudioDevicePropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
    AudioObjectSetPropertyData(dev, &addr, 0, nil, UInt32(MemoryLayout<AudioStreamBasicDescription>.size), &fmt)
    AudioDeviceStart(dev, renderProc!)
    // stdin → ring
    let h = FileHandle.standardInput
    DispatchQueue.global().async {
        while true {
            let chunk = h.readData(ofLength: 4096)
            if chunk.isEmpty { break }
            chunk.withUnsafeBytes { (p: UnsafeRawBufferPointer) in
                let ints = p.bindMemory(to: Int16.self)
                ringLock.lock()
                for v in ints {
                    if ringCount < ring.count {
                        ring[ringWrite] = v
                        ringWrite = (ringWrite + 1) % ring.count
                        ringCount += 1
                    }
                }
                ringLock.unlock()
            }
        }
    }
    RunLoop.main.run()
}

func cap(named name: String) {
    guard let dev = findDevice(named: name) else { FileHandle.standardError.write("device introuvable: \(name)\n".data(using: .utf8)!); exit(1) }
    // Lit le format natif du device (scope input)
    var addr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreamFormat, mScope: kAudioDevicePropertyScopeInput, mElement: kAudioObjectPropertyElementMain)
    var native = AudioStreamBasicDescription()
    var sz = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    let st0 = AudioObjectGetPropertyData(dev, &addr, 0, nil, &sz, &native)
    FileHandle.standardError.write("native fmt rc=\(st0) rate=\(native.mSampleRate) ch=\(native.mChannelsPerFrame) bits=\(native.mBitsPerChannel) flags=\(native.mFormatFlags)\n".data(using: .utf8)!)
    gChannels = max(1, Int(native.mChannelsPerFrame))
    gIsFloat = (native.mFormatFlags & kAudioFormatFlagIsFloat) != 0
    gBytesPerSample = Int(native.mBitsPerChannel) / 8
    var ioProc: AudioDeviceIOProcID? = nil
    let cb: AudioDeviceIOProc = { (_ inDevice: AudioDeviceID, _ inNow: UnsafePointer<AudioTimeStamp>, _ inInputData: UnsafePointer<AudioBufferList>, _ inInputTime: UnsafePointer<AudioTimeStamp>, _ outOutputData: UnsafeMutablePointer<AudioBufferList>, _ inOutputTime: UnsafePointer<AudioTimeStamp>, _ inHostTime: UnsafeMutableRawPointer?) -> OSStatus in
        let data = inInputData
        guard let mData = data.pointee.mBuffers.mData else { return noErr }
        let frames = Int(data.pointee.mBuffers.mDataByteSize) / (gBytesPerSample * gChannels)
        var out = [Int16](repeating: 0, count: frames)
        if gIsFloat {
            let f = mData.assumingMemoryBound(to: Float32.self)
            for i in 0..<frames { let v = f[i * gChannels]; out[i] = Int16(max(-1, min(1, v)) * 32767) }
        } else {
            let s = mData.assumingMemoryBound(to: Int16.self)
            for i in 0..<frames { out[i] = s[i * gChannels] }
        }
        out.withUnsafeBytes { _ = fwrite($0.baseAddress, 2, frames, stdout) }
        fflush(stdout)
        return noErr
    }
    let rc1 = AudioDeviceCreateIOProcID(dev, cb, nil, &ioProc)
    let rc2 = AudioDeviceStart(dev, ioProc!)
    FileHandle.standardError.write("start rc1=\(rc1) rc2=\(rc2)\n".data(using: .utf8)!)
    RunLoop.main.run()
}

let args = CommandLine.arguments
if args.count < 2 { FileHandle.standardError.write("usage: audiobridge list|switch-out|switch-in|cap|play <nom>\n".data(using: .utf8)!); exit(1) }
switch args[1] {
case "list": list()
case "switch-out": guard let d = findDevice(named: args[2]) else { exit(1) }; setDefault(device: d, selector: kAudioHardwarePropertyDefaultOutputDevice)
case "switch-in": guard let d = findDevice(named: args[2]) else { exit(1) }; setDefault(device: d, selector: kAudioHardwarePropertyDefaultInputDevice)
case "cap": cap(named: args[2])
case "play": play(named: args[2])
default: exit(1)
}
