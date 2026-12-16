import AppKit
import ScreenCaptureKit
import ImageIO

let titles = ["朋友圈", "视频号", "搜一搜", "游戏", "小程序"]
let cli = "/Applications/Surge.app/Contents/Applications/surge-cli"
let probe = "discover.wechat-toggle.invalid"
let bundle = "com.tencent.xinWeChat"

func flags(_ text: String) -> [Bool]? {
    guard let row = text.split(separator:"\n").first(where: { $0.contains(probe) && $0.contains("wxmask-") }),
          let start = row.range(of:"wxmask-")?.upperBound,
          let end = row[start...].range(of:".wechat-toggle.invalid")?.lowerBound else { return nil }
    let values = row[start..<end].lowercased().split(separator:"-",omittingEmptySubsequences:false)
    guard values.count == 5, values.allSatisfy({ ["false","true","0","1"].contains($0) }) else { return nil }
    return values.map { $0 == "true" || $0 == "1" }
}

// Read one simulated rule, never the profile or its credentials.
func settings() -> [Bool]? {
    let proc = Process(), pipe = Pipe()
    proc.executableURL = URL(fileURLWithPath:cli)
    proc.arguments = ["rule","match",probe]
    proc.standardOutput = pipe
    proc.standardError = FileHandle.nullDevice
    do { try proc.run() } catch { return nil }
    DispatchQueue.global().asyncAfter(deadline:.now()+3) { if proc.isRunning { proc.terminate() } }
    let data = pipe.fileHandleForReading.readDataToEndOfFile()
    proc.waitUntilExit()
    guard proc.terminationStatus == 0 else { return nil }
    return flags(String(decoding:data,as:UTF8.self))
}

struct Pixel {
    let r:Int, g:Int, b:Int
    var white:Bool { min(r,g,b)>205 }
    var green:Bool { g>110 && g-r>65 && g-b>22 }
    var gray:Bool { max(r,g,b)-min(r,g,b)<27 }
    var color:NSColor { NSColor(srgbRed:CGFloat(r)/255,green:CGFloat(g)/255,blue:CGFloat(b)/255,alpha:1) }
    func matches(_ i:Int) -> Bool {
        switch i {
        case 0: return green
        case 1: return r>200 && g>85 && r-g>40 && g-b>45
        case 2: return r>190 && r-g>80 && r-b>65
        case 3: return max(r,g,b)-min(r,g,b)>75 && max(r,g,b)>155
        default: return b>158 && b-r>45 && b-g>40 && abs(r-g)<50
        }
    }
}

// Geometry in macOS points from the supplied 2x screenshot. Only sample the icon column.
let strip = CGRect(x:62,y:46,width:44,height:252)
struct Detection {
    let background:Pixel
    let dy:Int
    func rect(_ i:Int) -> CGRect {
        CGRect(x:60,y:52+dy+i*48,width:240,height:48)
    }
}
func identify(_ image: CGImage) -> Detection? {
    let w = Int(strip.width)*2, h = Int(strip.height)*2
    var bytes = [UInt8](repeating:0,count:w*h*4)
    guard let space = CGColorSpace(name:CGColorSpace.sRGB) else { return nil }
    let ok = bytes.withUnsafeMutableBytes { data -> Bool in
        guard let ctx = CGContext(data:data.baseAddress,width:w,height:h,bitsPerComponent:8,bytesPerRow:w*4,space:space,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
        ctx.draw(image,in:CGRect(x:0,y:0,width:w,height:h))
        return true
    }
    guard ok else { return nil }
    func pix(_ x:Int,_ y:Int) -> Pixel {
        let n=(y*w+x)*4
        return Pixel(r:Int(bytes[n]),g:Int(bytes[n+1]),b:Int(bytes[n+2]))
    }
    let centers=(0..<5).map { 60+$0*96 }
    let selected=centers.indices.filter { pix(8,centers[$0]).green && pix(80,centers[$0]).green }
    guard selected.count==1, let active=selected.first else { return nil }
    var y=centers[active]
    while y>0 && pix(8,y-1).green { y-=1 }
    let delta=y-(centers[active]-48)
    guard abs(delta)<=10 else { return nil }
    var neutral=[Pixel]()
    for i in centers.indices {
        let cy=centers[i]+delta
        let bg=pix(8,cy)
        if i != active {
            guard bg.gray, pix(80,cy).gray else { return nil }
            neutral.append(bg)
        }
        var hit=0
        for py in cy-20...cy+20 {
            for px in 28...68 {
                let p=pix(px,py)
                if i == active ? p.white : p.matches(i) { hit+=1 }
            }
        }
        guard hit>38 else { return nil }
    }
    neutral.sort { $0.r < $1.r }
    return Detection(background:neutral[neutral.count/2],dy:Int((Double(delta)/2).rounded()))
}

func frontWeChat() -> NSRunningApplication? {
    guard let app = NSWorkspace.shared.frontmostApplication, app.bundleIdentifier == bundle else { return nil }
    return app
}
struct Target: Equatable {
    let id: CGWindowID
    let frame: CGRect
}
func window(_ pid:pid_t) -> Target? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] else { return nil }
    for info in list where info[kCGWindowOwnerPID as String] as? pid_t == pid && info[kCGWindowLayer as String] as? Int == 0 {
        guard let bounds=info[kCGWindowBounds as String] as? NSDictionary,
              let rect=CGRect(dictionaryRepresentation:bounds),
              let id=info[kCGWindowNumber as String] as? CGWindowID else { return nil }
        if rect.width<40 || rect.height<40 { continue }
        guard rect.width>=600 && rect.height>=340 else { return nil }
        return Target(id:id,frame:rect)
    }
    return nil
}

@MainActor
func detect(_ target:Target) async throws -> Detection? {
    let layout=try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true)
    let crop=strip.offsetBy(dx:target.frame.minX,dy:target.frame.minY)
    guard let win=layout.windows.first(where:{$0.windowID==target.id && $0.owningApplication?.bundleIdentifier==bundle}),
          let screen=layout.displays.first(where:{$0.frame.contains(crop)}) else { return nil }
    let filter=SCContentFilter(display:screen,including:[win])
    let c=SCStreamConfiguration()
    c.sourceRect=crop.offsetBy(dx:-screen.frame.minX,dy:-screen.frame.minY)
    c.width=Int(strip.width)*2
    c.height=Int(strip.height)*2
    c.showsCursor=false
    c.ignoreShadowsDisplay=true
    c.includeChildWindows=false
    c.backgroundColor=CGColor.clear
    let image=try await SCScreenshotManager.captureImage(contentFilter:filter,configuration:c)
    return identify(image)
}

@MainActor
final class Helper:NSObject,NSApplicationDelegate {
    var bar:NSStatusItem!
    let status=NSMenuItem(title:"正在读取 Surge",action:nil,keyEquivalent:"")
    let info=NSMenuItem(title:"",action:nil,keyEquivalent:"")
    var panels=[NSPanel]()
    var hidden:[Bool]?
    var paused=false
    var reading=false, checking=false
    var lastTarget:Target?
    var lastSeen=Date.distantPast, lastRead=Date.distantPast
    var timer:Timer?
    var lastScan=Date.distantPast
    func applicationDidFinishLaunching(_ notification:Notification) {
        bar=NSStatusBar.system.statusItem(withLength:NSStatusItem.variableLength)
        bar.button?.image=NSImage(systemSymbolName:"eye.slash",accessibilityDescription:"微信发现页助手")
        bar.button?.toolTip="微信发现页助手"
        let menu=NSMenu()
        menu.addItem(status)
        menu.addItem(info)
        menu.addItem(.separator())
        func action(_ title:String,_ sel:Selector) {
            let item=menu.addItem(withTitle:title,action:sel,keyEquivalent:"")
            item.target=self
        }
        action("读取 Surge 开关",#selector(refresh))
        action("允许识别微信侧栏…",#selector(permit))
        action("暂停遮挡",#selector(toggle(_:)))
        action("使用说明",#selector(help))
        menu.addItem(.separator())
        action("退出并恢复显示",#selector(quit))
        bar.menu=menu
        for _ in titles {
            let p=NSPanel(contentRect:.zero,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
            p.hidesOnDeactivate=false
            p.level = .floating
            p.hasShadow=false
            p.isOpaque=true
            p.isReleasedWhenClosed=false
            p.collectionBehavior=[.canJoinAllSpaces,.fullScreenAuxiliary,.ignoresCycle,.transient]
            p.isMovable=false
            p.ignoresMouseEvents=false
            panels.append(p)
        }
        NSWorkspace.shared.notificationCenter.addObserver(self,selector:#selector(clear),name:NSWorkspace.didActivateApplicationNotification,object:nil)
        refresh()
        timer=Timer.scheduledTimer(withTimeInterval:0.14,repeats:true) { [weak self] _ in
            MainActor.assumeIsolated { self?.tick() }
        }
        timer?.tolerance=0.035
    }
    @objc func clear() {
        for panel in panels where panel.isVisible { panel.orderOut(nil) }
        lastTarget=nil
    }
    @objc func quit() { clear();NSApp.terminate(nil) }
    @objc func toggle(_ item:NSMenuItem) {
        paused.toggle()
        clear()
        item.title=paused ? "继续遮挡" : "暂停遮挡"
        tick()
    }
    @objc func permit() {
        if !CGPreflightScreenCaptureAccess() { _=CGRequestScreenCaptureAccess() }
        if !CGPreflightScreenCaptureAccess(), let url=URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
            NSWorkspace.shared.open(url)
        }
    }
    @objc func help() {
        if let url=Bundle.main.url(forResource:"使用说明",withExtension:"txt") { NSWorkspace.shared.open(url) }
    }
    @objc func refresh() {
        guard !reading else { return }
        reading=true
        lastRead=Date()
        Task {
            let f=await Task.detached(priority:.utility) { settings() }.value
            reading=false
            if f != hidden { clear() }
            hidden=f
            let names=titles.indices.filter { f?[$0]==true }.map { titles[$0] }
            info.title=names.isEmpty ? "未隐藏任何入口" : "隐藏 " + names.joined(separator:"、")
            tick()
        }
    }
    func tick() {
        guard !paused else { status.title="已暂停";return }
        let front=frontWeChat()
        if front != nil && Date().timeIntervalSince(lastRead)>2.0 { refresh() }
        guard let f=hidden else { clear();status.title="未读取到模块，请在 Surge 中启用";return }
        guard f.contains(true) else { clear();status.title="全部显示";return }
        guard let app=front else { clear();status.title="等待微信置前";return }
        guard CGPreflightScreenCaptureAccess() else { clear();status.title="需要屏幕录制权限来识别侧栏";return }
        guard let target=window(app.processIdentifier) else { clear();status.title="等待微信主窗口";return }
        if target != lastTarget || Date().timeIntervalSince(lastSeen)>1 { clear() }
        guard !checking && Date().timeIntervalSince(lastScan)>0.23 else { return }
        checking=true
        lastScan=Date()
        Task {
            defer { checking=false }
            let result=try? await detect(target)
            guard !paused, f==hidden, frontWeChat()?.processIdentifier==app.processIdentifier,
                  window(app.processIdentifier)==target, let d=result,
                  let top=NSScreen.screens.first?.frame.maxY else {
                clear();status.title="等待识别微信发现页";return
            }
            lastSeen=Date()
            lastTarget=target
            status.title="正在遮挡发现页入口"
            for i in panels.indices {
                let panel=panels[i]
                guard f[i] else { if panel.isVisible {panel.orderOut(nil)};continue }
                let r=d.rect(i)
                let frame=CGRect(x:target.frame.minX+r.minX,y:top-target.frame.minY-r.maxY,width:r.width,height:r.height)
                if frame != panel.frame { panel.setFrame(frame,display:false) }
                panel.backgroundColor=d.background.color
                if !panel.isVisible { panel.orderFrontRegardless() }
            }
        }
    }
}
