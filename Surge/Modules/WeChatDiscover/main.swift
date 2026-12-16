import AppKit
MainActor.assumeIsolated {
    let app=NSApplication.shared
    let helper=Helper()
    app.setActivationPolicy(.accessory)
    app.delegate=helper
    withExtendedLifetime(helper) { app.run() }
}
