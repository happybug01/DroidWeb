import UIKit
import SwiftUI
import WebKit
import Network

// ============================================================
//  DroidWeb Client iOS — connexion au serveur DroidWeb (ws-scrcpy)
//  Fichier unique : AppDelegate + écran de connexion + WebView + scan réseau
// ============================================================

@main
enum Bootstrap {
    static func main() {
        UIApplicationMain(CommandLine.argc, CommandLine.unsafeArgv, nil, NSStringFromClass(AppDelegate.self))
    }
}

class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ application: UIApplication, didFinishLaunchingWithOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let vc = UIHostingController(rootView: ConnectView())
        window = UIWindow(frame: UIScreen.main.bounds)
        window?.rootViewController = vc
        window?.makeKeyAndVisible()
        return true
    }
}

// ---------- Écran de connexion ----------
struct ConnectView: View {
    @AppStorage("server") private var server: String = ""
    @State private var scanning = false
    @State private var scanProgress = 0
    @State private var found: [String] = []
    @State private var connectUrl: IdentifiableString? = nil

    var body: some View {
        NavigationView {
            ScrollView {
                VStack(spacing: 18) {
                    Image(systemName: "iphone.and.arrow.forward").font(.system(size: 54)).foregroundColor(.teal).padding(.top, 30)
                    Text("DroidWeb Client").font(.largeTitle).bold()
                    Text("Connectez-vous au vrai Android qui tourne sur votre ordinateur (même Wi-Fi).").font(.subheadline).foregroundColor(.secondary).multilineTextAlignment(.center)

                    TextField("Adresse du serveur (ex. 192.168.1.20:8000)", text: $server)
                        .textFieldStyle(.roundedBorder)
                        .keyboardType(.URL)
                        .autocapitalization(.none)
                        .disableAutocorrection(true)

                    Button {
                        if let u = normalized(server) { connectUrl = IdentifiableString(value: u) }
                    } label: {
                        Label("SE CONNECTER", systemImage: "qrcode").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent).disabled(server.trimmingCharacters(in: .whitespaces).isEmpty)

                    Button {
                        Task { await scan() }
                    } label: {
                        Label(scanning ? "Scan… \(scanProgress)%" : "Scanner mon réseau", systemImage: "wifi").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered).disabled(scanning)

                    if !found.isEmpty {
                        VStack(alignment: .leading) {
                            Text("Serveurs trouvés :").font(.headline)
                            ForEach(found, id: \.self) { f in
                                Button("🖥 \(f)") { server = f }.foregroundColor(.blue)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal)
                    }
                    Spacer()
                    Button {
                        Task { await checkUpdate() }
                    } label: {
                        Label("🔄 Vérifier les mises à jour", systemImage: "arrow.triangle.2.circlepath")
                    }
                    .buttonStyle(.bordered)
                    Text(deviceInfo()).font(.footnote).foregroundColor(.secondary).multilineTextAlignment(.center)
                }
                .padding(.horizontal)
            }
            .navigationTitle("DroidWeb")
            .fullScreenCover(item: $connectUrl) { item in WebViewScreen(url: item.value) }
            .sheet(isPresented: $updateSheet) {
                if let rel = updateRelease { UpdateView(release: rel) }
            }
        }
    }

    func normalized(_ s: String) -> String? {
        var t = s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "http://", with: "").replacingOccurrences(of: "https://", with: "")
        while t.hasSuffix("/") { t.removeLast() }
        return t.isEmpty ? nil : "http://" + t
    }

    func localIPv4() -> String? {
        var addr = sockaddr_in()
        guard getifaddrs(nil) == 0 else { return nil }
        // énumération simple via Network framework n'existe pas ; on utilise getifaddrs
        var ifap: UnsafeMutablePointer<ifaddrs>? = nil
        guard getifaddrs(&ifap) == 0, let first = ifap else { return nil }
        defer { freeifaddrs(ifap) }
        var ptr = first
        while let p = ptr {
            let flags = Int32(p.pointee.ifa_flags)
            if p.pointee.ifa_addr.pointee.sa_family == UInt8(AF_INET), (flags & UInt32(IFF_LOOPBACK)) == 0, (flags & UInt32(IFF_UP)) != 0 {
                var a = p.pointee.ifa_addr.pointee
                withUnsafePointer(to: &a) { ptr in
                    let s = String(cString: inet_ntoa(ptr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { $0.sin_addr }))
                    if s != "127.0.0.1" { return s }
                }
            }
            ptr = p.pointee.ifa_next
        }
        return nil
    }

    func probe(_ host: String) async -> Bool {
        await withCheckedContinuation { cont in
            let conn = NWConnection(host: NWEndpoint.Host(host), port: NWEndpoint.Port(8000), using: .tcp)
            var done = false
            let finish: (Bool) -> Void = { ok in if !done { done = true; cont.resume(returning: ok) } }
            conn.stateUpdateHandler = { state in
                switch state {
                case .ready: finish(true); conn.cancel()
                case .failed, .cancelled: finish(false)
                default: break
                }
            }
            conn.start(queue: .global())
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.5) { finish(false); conn.cancel() }
        }
    }

    func scan() async {
        guard let ip = localIPv4() else { return }
        scanning = true; found = []; scanProgress = 0
        let prefix = ip.split(separator: ".").dropLast().joined(separator: ".")
        var results: [String] = []
        await withTaskGroup(of: (Int, Bool).self) { group in
            var next = 1
            var active = 0
            for i in 1...254 {
                group.addTask { (i, await probe("\(prefix).\(i)")) }
            }
            for await (i, ok) in group {
                if ok { results.append("\(prefix).\(i):8000") }
                scanProgress = i * 100 / 254
            }
        }
        found = results.sorted()
        scanning = false
    }

    // Vérifie la dernière release GitHub et présente la belle feuille de mise à jour
    // (téléchargement du .ipa avec progression, puis installation guidée).
    @State private var updateRelease: GitHubRelease? = nil
    @State private var updateSheet = false

    func checkUpdate() async {
        do {
            let rel = try await fetchLatestRelease()
            let current = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
            let newer = rel.tag_name.compare("v" + current, options: .numeric) == .orderedDescending
            await MainActor.run {
                let alert = UIAlertController(
                    title: newer ? "🎉 Nouvelle version \(rel.tag_name)" : "✅ À jour",
                    message: newer
                        ? "DroidWeb Client \(rel.tag_name) est disponible (vous avez \(current))."
                        : "Vous avez déjà la dernière version (\(current)).",
                    preferredStyle: .alert)
                if newer {
                    alert.addAction(UIAlertAction(title: "Voir la mise à jour", style: .default) { _ in
                        updateRelease = rel; updateSheet = true
                    })
                }
                alert.addAction(UIAlertAction(title: "OK", style: .cancel))
                UIApplication.shared.windows.first?.rootViewController?.present(alert, animated: true)
            }
        } catch { /* hors ligne : on ignore */ }
    }

    func fetchLatestRelease() async throws -> GitHubRelease {
        let url = URL(string: "https://api.github.com/repos/happybug01/DroidWeb/releases/latest")!
        var req = URLRequest(url: url)
        req.setValue("DroidWeb-Client", forHTTPHeaderField: "User-Agent")
        let (data, _) = try await URLSession.shared.data(for: req)
        return try JSONDecoder().decode(GitHubRelease.self, from: data)
    }

    func deviceInfo() -> String {
        let p = ProcessInfo.processInfo
        let gb = Double(p.physicalMemory) / 1e9
        let model = UIDevice.current.model
        let sys = UIDevice.current.systemName + " " + UIDevice.current.systemVersion
        var storage = "?"
        if let cap = try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityKey]).volumeAvailableCapacity {
            storage = String(format: "%.1f Go libres", Double(cap) / 1e9)
        }
        return "\(model) · \(sys) · RAM \(String(format: "%.1f", gb)) Go · \(storage)"
    }
}

struct IdentifiableString: Identifiable { let id = UUID(); let value: String }

// ---------- Écran WebView (Android distant) ----------
struct WebViewScreen: View {
    let url: String
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationView {
            WebView(url: URL(string: url)!)
                .ignoresSafeArea(edges: .bottom)
                .toolbar {
                    ToolbarItem(placement: .navigationBarLeading) {
                        Button("Retour") { dismiss() }
                    }
                }
        }
    }
}

struct WebView: UIViewRepresentable {
    let url: URL
    func makeUIView(context: Context) -> WKWebView {
        let w = WKWebView(frame: .zero)
        w.allowsBackForwardNavigationGestures = true
        w.load(URLRequest(url: url))
        return w
    }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

// ============================================================
//  Mise à jour : modèle release GitHub + feuille de téléchargement
//  avec progression + installation guidée (iOS ne s'auto-installe pas).
// ============================================================

struct GitHubRelease: Decodable {
    let tag_name: String
    let name: String?
    let body: String?
    let html_url: String
    let assets: [Asset]
    struct Asset: Decodable { let name: String; let size: Int; let browser_download_url: String }
    var ipa: Asset? { assets.first { $0.name == "DroidWeb-Client.ipa" } }
}

@MainActor
final class DownloadDelegate: NSObject, URLSessionDownloadDelegate {
    var onProgress: ((Double) -> Void)?
    var onDone: ((URL) -> Void)?
    var onError: ((Error) -> Void)?
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        onProgress?(Double(totalBytesWritten) / Double(max(totalBytesExpectedToWrite, 1)))
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        onDone?(location)
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let e = error { onError?(e) }
    }
}

struct UpdateView: View {
    let release: GitHubRelease
    @Environment(\.dismiss) private var dismiss
    @State private var progress: Double = 0
    @State private var state: DownloadState = .idle
    @State private var savedPath: String = ""
    @State private var showHelp = false

    enum DownloadState { case idle, downloading, done, error }

    var body: some View {
        NavigationView {
            VStack(spacing: 18) {
                Image(systemName: "arrow.down.circle.fill").font(.system(size: 52)).foregroundColor(.teal)
                Text("DroidWeb Client \(release.tag_name)").font(.title2).bold()
                if let notes = release.body, !notes.isEmpty {
                    ScrollView { Text(notes).font(.footnote).foregroundColor(.secondary) }
                        .frame(maxHeight: 140)
                }
                if let ipa = release.ipa {
                    Text("Fichier : \(ipa.name) — \(String(format: "%.1f", Double(ipa.size) / 1e6)) Mo").font(.caption).foregroundColor(.secondary)
                }

                switch state {
                case .idle:
                    Button {
                        Task { await download() }
                    } label: {
                        Label("Télécharger la mise à jour", systemImage: "arrow.down.circle").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(release.ipa == nil)
                case .downloading:
                    ProgressView(value: progress).progressViewStyle(.linear)
                    Text("Téléchargement… \(Int(progress * 100)) %").font(.caption)
                case .done:
                    Label("Téléchargé ✔", systemImage: "checkmark.circle.fill").foregroundColor(.green).font(.headline)
                    Text("Fichier enregistré dans l'app **Fichiers** :\n\(savedPath)").font(.footnote).multilineTextAlignment(.center)
                    Button("Ouvrir Fichiers") {
                        if let url = URL(string: "shareddocuments://") { UIApplication.shared.open(url) }
                    }.buttonStyle(.bordered)
                    Button("Comment installer ?") { showHelp = true }
                        .buttonStyle(.bordered)
                    Text("Puis lancez la nouvelle version : c'est elle qui s'ouvre (relance).").font(.caption2).foregroundColor(.secondary)
                case .error:
                    Label("Échec du téléchargement", systemImage: "xmark.circle").foregroundColor(.red)
                    Button("Réessayer") { Task { await download() } }.buttonStyle(.bordered)
                }

                Spacer()
                Button("Fermer", role: .cancel) { dismiss() }.foregroundColor(.secondary)
            }
            .padding()
            .navigationTitle("Mise à jour")
            .sheet(isPresented: $showHelp) {
                UpdateHelpView().presentationDetents([.medium, .large])
            }
        }
    }

    func download() async {
        guard let ipa = release.ipa else { return }
        state = .downloading
        progress = 0
        let delegate = DownloadDelegate()
        let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
        await MainActor.run {
            delegate.onProgress = { p in Task { @MainActor in progress = p } }
        }
        do {
            let (location, _) = try await session.download(for: URLRequest(url: URL(string: ipa.browser_download_url)!))
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            let dest = docs.appendingPathComponent("DroidWeb-Client.ipa")
            try? FileManager.default.removeItem(at: dest)
            try FileManager.default.copyItem(at: location, to: dest)
            await MainActor.run {
                savedPath = "DroidWeb-Client.ipa (dossier de l'app DroidWeb, visible dans Fichiers)"
                state = .done
            }
        } catch {
            await MainActor.run { state = .error }
        }
        session.finishTasksAndInvalidate()
    }
}

struct UpdateHelpView: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationView {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Installer le .ipa sur iPhone (compte gratuit)").font(.headline)
                    Text("1. Le .ipa téléchargé est dans l'app Fichiers (dossier de DroidWeb).")
                    Text("2. Branchez l'iPhone au Mac → ouvrez Xcode → Window → Devices and Simulators → '+' → sélectionnez le .ipa.")
                    Text("3. Ou sur Mac récent : copiez le .ipa sur le Mac et double-cliquez dessus (il s'installe via le Finder).")
                    Text("4. Sur l'iPhone : Réglages → Général → VPN et gestion d'appareil → faites confiance au certificat « Apple Development ».")
                    Text("5. Lancez la nouvelle app DroidWeb : c'est la mise à jour qui démarre.")
                    Text("Rappel : signature development gratuite = validité 7 jours, 3 appareils max. Au-delà, re-signez via Xcode.").font(.footnote).foregroundColor(.secondary)
                }.padding()
            }
            .navigationTitle("Installation")
            .toolbar { ToolbarItem(placement: .navigationBarTrailing) { Button("Fermer") { dismiss() } } }
        }
    }
}
