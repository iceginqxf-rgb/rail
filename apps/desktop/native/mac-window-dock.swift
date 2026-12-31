import Cocoa
import ApplicationServices
import Foundation

// MARK: - Models

struct AppInfoPayload: Encodable {
  let bundleId: String
  let name: String
  let pid: Int32
  let hasVisibleWindow: Bool
  let isActive: Bool
  let iconDataUrl: String
}

struct ListAppsResponse: Encodable {
  let axTrusted: Bool
  let apps: [AppInfoPayload]
}

struct WindowRectPayload: Encodable, Equatable {
  let x: Int
  let y: Int
  let width: Int
  let height: Int
}

struct DaemonStatePayload: Encodable, Equatable {
  let type: String
  let axTrusted: Bool
  let canFitTarget: Bool
  let targetBundleId: String?
  let targetRunning: Bool
  let targetHidden: Bool
  let onStage: Bool
  let frontmostBundleId: String?
  let frontmostPid: Int32?
  let window: WindowRectPayload?
}

struct IncomingCommand: Decodable {
  let cmd: String
  let bundleId: String?
  let railPid: Int32?
  let x: Double?
  let y: Double?
  let width: Double?
  let height: Double?
}

// MARK: - CGWindow & AX Helpers

private let minRealWindowWidth: CGFloat = 260
private let minRealWindowHeight: CGFloat = 260

private func isRailApp(_ app: NSRunningApplication, excludePid: Int32?) -> Bool {
  if let excludePid, app.processIdentifier == excludePid {
    return true
  }
  if let bid = app.bundleIdentifier {
    if bid == "app.rail.desktop" || bid == "app.rail.lite" || bid == "com.github.Electron" {
      return true
    }
  }
  return false
}

private func visibleWindows(for pid: pid_t? = nil) -> [pid_t: [CGRect]] {
  guard
    let rawList = CGWindowListCopyWindowInfo(
      [.optionOnScreenOnly, .excludeDesktopElements],
      kCGNullWindowID
    ) as? [[String: Any]]
  else {
    return [:]
  }

  var result: [pid_t: [CGRect]] = [:]
  for item in rawList {
    guard
      let ownerPid = item[kCGWindowOwnerPID as String] as? Int32,
      pid == nil || ownerPid == pid,
      let layer = item[kCGWindowLayer as String] as? Int,
      layer == 0,
      let boundsDict = item[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation: boundsDict)
    else {
      continue
    }
    if rect.width >= minRealWindowWidth && rect.height >= minRealWindowHeight {
      result[ownerPid, default: []].append(rect)
    }
  }
  return result
}

// A background helper can share the bundle ID of the interactive host.
// Use the same preference for listing, activation and tracking.
private func preferredApp(
  _ apps: [NSRunningApplication], visible: [pid_t: [CGRect]]
) -> NSRunningApplication? {
  guard apps.count > 1 else { return apps.first }
  let onStage = apps.filter { visible[$0.processIdentifier] != nil }
  let candidates = onStage.isEmpty ? apps : onStage
  return candidates.first(where: { $0.isActive }) ?? candidates.first
}

private func encodeAppIconBase64(_ image: NSImage?) -> String {
  guard let image else { return "" }
  let targetSize = NSSize(width: 32, height: 32)
  guard
    let bitmap = NSBitmapImageRep(
      bitmapDataPlanes: nil,
      pixelsWide: 32,
      pixelsHigh: 32,
      bitsPerSample: 8,
      samplesPerPixel: 4,
      hasAlpha: true,
      isPlanar: false,
      colorSpaceName: .deviceRGB,
      bytesPerRow: 0,
      bitsPerPixel: 0
    )
  else {
    return ""
  }

  NSGraphicsContext.saveGraphicsState()
  if let ctx = NSGraphicsContext(bitmapImageRep: bitmap) {
    NSGraphicsContext.current = ctx
    ctx.imageInterpolation = .high
    image.draw(in: NSRect(origin: .zero, size: targetSize))
  }
  NSGraphicsContext.restoreGraphicsState()

  guard let pngData = bitmap.representation(using: .png, properties: [:]) else {
    return ""
  }
  return "data:image/png;base64,\(pngData.base64EncodedString())"
}

private func getPrimaryAXWindow(pid: pid_t) -> AXUIElement? {
  let appEl = AXUIElementCreateApplication(pid)
  var winRef: CFTypeRef?
  var err = AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &winRef)
  if err != .success || winRef == nil {
    err = AXUIElementCopyAttributeValue(appEl, kAXMainWindowAttribute as CFString, &winRef)
  }
  if (err != .success || winRef == nil) {
    var windowsRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute as CFString, &windowsRef) == .success,
       let windows = windowsRef as? [AXUIElement],
       let first = windows.first
    {
      return first
    }
    return nil
  }
  return (winRef as! AXUIElement)
}

private func readAXWindowFrame(_ winEl: AXUIElement) -> CGRect? {
  var posRef: CFTypeRef?
  var sizeRef: CFTypeRef?
  let posErr = AXUIElementCopyAttributeValue(winEl, kAXPositionAttribute as CFString, &posRef)
  let sizeErr = AXUIElementCopyAttributeValue(winEl, kAXSizeAttribute as CFString, &sizeRef)
  guard posErr == .success, sizeErr == .success, let p = posRef, let s = sizeRef else {
    return nil
  }

  var origin = CGPoint.zero
  var size = CGSize.zero
  guard
    AXValueGetValue(p as! AXValue, .cgPoint, &origin),
    AXValueGetValue(s as! AXValue, .cgSize, &size)
  else {
    return nil
  }
  guard size.width >= minRealWindowWidth && size.height >= minRealWindowHeight else {
    return nil
  }
  return CGRect(origin: origin, size: size)
}

private func writeAXWindowFrame(_ winEl: AXUIElement, x: Double, y: Double, width: Double, height: Double) {
  var pt = CGPoint(x: x, y: y)
  var sz = CGSize(width: width, height: height)
  if let posVal = AXValueCreate(.cgPoint, &pt) {
    AXUIElementSetAttributeValue(winEl, kAXPositionAttribute as CFString, posVal)
  }
  if let sizeVal = AXValueCreate(.cgSize, &sz) {
    AXUIElementSetAttributeValue(winEl, kAXSizeAttribute as CFString, sizeVal)
  }
  // Re-apply position after size change in case app enforces min/max width clamping
  if let posVal = AXValueCreate(.cgPoint, &pt) {
    AXUIElementSetAttributeValue(winEl, kAXPositionAttribute as CFString, posVal)
  }
}

// MARK: - List Apps Mode

private func runListApps(excludePid: Int32?) {
  let visible = visibleWindows()
  let candidates = NSWorkspace.shared.runningApplications.filter {
    !$0.isTerminated && !isRailApp($0, excludePid: excludePid) &&
      ($0.activationPolicy == .regular ||
        ($0.activationPolicy == .accessory && visible[$0.processIdentifier] != nil))
  }

  let groups = Dictionary(grouping: candidates, by: { $0.bundleIdentifier ?? "" })
  let apps = groups.compactMap { bundleId, matches -> AppInfoPayload? in
    guard !bundleId.isEmpty, let app = preferredApp(matches, visible: visible) else { return nil }
    let pid = app.processIdentifier
    return AppInfoPayload(
      bundleId: bundleId,
      name: app.localizedName ?? bundleId,
      pid: pid,
      hasVisibleWindow: visible[pid] != nil,
      isActive: app.isActive,
      iconDataUrl: encodeAppIconBase64(app.icon)
    )
  }

  let sorted = apps.sorted { a, b in
    if a.hasVisibleWindow != b.hasVisibleWindow {
      return a.hasVisibleWindow && !b.hasVisibleWindow
    }
    if a.isActive != b.isActive {
      return a.isActive && !b.isActive
    }
    return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
  }

  let resp = ListAppsResponse(axTrusted: AXIsProcessTrusted(), apps: sorted)
  let encoder = JSONEncoder()
  if let data = try? encoder.encode(resp), let str = String(data: data, encoding: .utf8) {
    print(str)
    fflush(stdout)
  }
}

// MARK: - Daemon Mode

private func axObserverCallback(
  _ observer: AXObserver,
  _ element: AXUIElement,
  _ notification: CFString,
  _ refcon: UnsafeMutableRawPointer?
) {
  guard let refcon else { return }
  let daemon = Unmanaged<DockDaemon>.fromOpaque(refcon).takeUnretainedValue()
  daemon.handleAXNotification()
}

final class DockDaemon: @unchecked Sendable {
  private var targetBundleId: String?
  private var excludePid: Int32?
  private var observedPid: pid_t?
  private var axObserver: AXObserver?
  private var pollTimer: Timer?
  private var currentIntervalMs: Int = 150
  private var lastMotionTime: TimeInterval = 0
  private var lastRect: WindowRectPayload?
  private var fitWindow: AXUIElement?
  private var lastEmitted: DaemonStatePayload?
  private let encoder = JSONEncoder()

  func start() {
    let wsCenter = NSWorkspace.shared.notificationCenter
    let wsNotifications: [NSNotification.Name] = [
      NSWorkspace.didActivateApplicationNotification,
      NSWorkspace.didHideApplicationNotification,
      NSWorkspace.didUnhideApplicationNotification,
      NSWorkspace.didLaunchApplicationNotification,
      NSWorkspace.didTerminateApplicationNotification
    ]
    for name in wsNotifications {
      wsCenter.addObserver(
        forName: name,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        self?.bumpMotionAndEmit()
      }
    }

    startStdinReader()
    rescheduleTimer(intervalMs: 450)
    emitState(force: true)
    RunLoop.main.run()
  }

  private func startStdinReader() {
    DispatchQueue.global(qos: .userInitiated).async { [weak self] in
      let decoder = JSONDecoder()
      while let line = readLine() {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { continue }
        guard let data = trimmed.data(using: .utf8),
              let cmd = try? decoder.decode(IncomingCommand.self, from: data)
        else {
          continue
        }
        DispatchQueue.main.async { [weak self] in
          self?.handleCommand(cmd)
        }
      }
      // Parent closed stdin pipe -> terminate cleanly
      DispatchQueue.main.async {
        exit(0)
      }
    }
  }

  private func handleCommand(_ cmd: IncomingCommand) {
    switch cmd.cmd {
    case "watch":
      targetBundleId = cmd.bundleId
      if let railPid = cmd.railPid {
        excludePid = railPid
      }
      lastEmitted = nil
      lastMotionTime = ProcessInfo.processInfo.systemUptime
      emitState(force: true)

    case "unwatch":
      targetBundleId = nil
      teardownObserver()
      lastEmitted = nil
      emitState(force: true)

    case "activate_target":
      if let bundleId = cmd.bundleId ?? targetBundleId,
         let (app, _) = targetSnapshot(bundleId: bundleId)
      {
        if app.isHidden {
          app.unhide()
        }
        app.activate(options: [])
        bumpMotionAndEmit()
      }

    case "fit_target":
      // Only resize the visible AX window that supplied this watch's geometry.
      if cmd.bundleId == targetBundleId, let winEl = fitWindow,
         let x = cmd.x,
         let y = cmd.y,
         let w = cmd.width,
         let h = cmd.height
      {
        writeAXWindowFrame(winEl, x: x, y: y, width: w, height: h)
        bumpMotionAndEmit()
      }

    case "prompt_ax":
      let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
      _ = AXIsProcessTrustedWithOptions([key: true] as CFDictionary)
      emitState(force: true)

    default:
      break
    }
  }

  func handleAXNotification() {
    bumpMotionAndEmit()
  }

  private func bumpMotionAndEmit() {
    lastMotionTime = ProcessInfo.processInfo.systemUptime
    emitState(force: false)
  }

  private func targetSnapshot(bundleId: String) -> (NSRunningApplication, [CGRect])? {
    let matches = NSWorkspace.shared.runningApplications.filter {
      $0.bundleIdentifier == bundleId && !$0.isTerminated && !isRailApp($0, excludePid: excludePid)
    }
    guard let first = matches.first else { return nil }
    let visible = visibleWindows(for: matches.count == 1 ? first.processIdentifier : nil)
    guard let app = preferredApp(matches, visible: visible) else { return nil }
    return (app, visible[app.processIdentifier] ?? [])
  }

  private func teardownObserver() {
    if let obs = axObserver {
      CFRunLoopRemoveSource(
        CFRunLoopGetMain(),
        AXObserverGetRunLoopSource(obs),
        .defaultMode
      )
    }
    axObserver = nil
    observedPid = nil
  }

  private func syncObserverIfNeeded(pid: pid_t?) {
    guard let pid else {
      teardownObserver()
      return
    }
    if observedPid == pid && axObserver != nil {
      return
    }

    teardownObserver()

    var observer: AXObserver?
    guard AXObserverCreate(pid, axObserverCallback, &observer) == .success, let obs = observer else {
      return
    }

    let appEl = AXUIElementCreateApplication(pid)
    let selfPtr = Unmanaged.passUnretained(self).toOpaque()
    let notifications = [
      kAXMovedNotification as CFString,
      kAXResizedNotification as CFString,
      kAXFocusedWindowChangedNotification as CFString,
      kAXMainWindowChangedNotification as CFString,
      kAXWindowMiniaturizedNotification as CFString,
      kAXWindowDeminiaturizedNotification as CFString
    ]
    for notif in notifications {
      AXObserverAddNotification(obs, appEl, notif, selfPtr)
    }

    CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(obs), .defaultMode)
    axObserver = obs
    observedPid = pid
  }

  private func rescheduleTimer(intervalMs: Int) {
    if pollTimer != nil && currentIntervalMs == intervalMs {
      return
    }
    pollTimer?.invalidate()
    currentIntervalMs = intervalMs
    pollTimer = Timer.scheduledTimer(
      withTimeInterval: Double(intervalMs) / 1000.0,
      repeats: true
    ) { [weak self] _ in
      self?.emitState(force: false)
    }
  }

  private func emitState(force: Bool) {
    let axTrusted = AXIsProcessTrusted()
    fitWindow = nil
    let frontApp = NSWorkspace.shared.frontmostApplication
    let frontBundleId = frontApp?.bundleIdentifier
    let frontPid = frontApp?.processIdentifier

    var targetRunning = false
    var targetHidden = false
    var onStage = false
    var windowRect: WindowRectPayload? = nil

    let snapshot = targetBundleId.flatMap { targetSnapshot(bundleId: $0) }
    syncObserverIfNeeded(pid: axTrusted ? snapshot?.0.processIdentifier : nil)
    if let (app, cgRects) = snapshot {
      targetRunning = true
      targetHidden = app.isHidden
      if !targetHidden {
        let pid = app.processIdentifier
        onStage = !cgRects.isEmpty
        if onStage {
          let chosenRect: CGRect?
          // A focused Electron window can be minimized or on another Space.
          // In that case follow a visible window without resizing the hidden one.
          if axTrusted, let winEl = getPrimaryAXWindow(pid: pid),
             let axRect = readAXWindowFrame(winEl),
             cgRects.contains(where: { rect in
               rect.insetBy(dx: -2, dy: -2).contains(axRect) &&
                 axRect.insetBy(dx: -2, dy: -2).contains(rect)
             }) {
            fitWindow = winEl
            chosenRect = axRect
          } else {
            chosenRect = cgRects.max(by: { ($0.width * $0.height) < ($1.width * $1.height) })
          }
          if let rect = chosenRect {
            windowRect = WindowRectPayload(
              x: Int(rect.origin.x.rounded()),
              y: Int(rect.origin.y.rounded()),
              width: Int(rect.size.width.rounded()),
              height: Int(rect.size.height.rounded())
            )
          }
        }
      }
    }

    if windowRect != lastRect {
      lastMotionTime = ProcessInfo.processInfo.systemUptime
      lastRect = windowRect
    }

    let now = ProcessInfo.processInfo.systemUptime
    let recentlyMoved = (now - lastMotionTime) < 1.5
    let targetIsFront = (targetBundleId != nil && frontBundleId == targetBundleId)
    let desiredInterval: Int
    if targetBundleId == nil || !targetRunning || !onStage {
      desiredInterval = 400
    } else if targetIsFront || recentlyMoved {
      desiredInterval = 33
    } else {
      desiredInterval = 150
    }
    rescheduleTimer(intervalMs: desiredInterval)

    let payload = DaemonStatePayload(
      type: "state",
      axTrusted: axTrusted,
      canFitTarget: fitWindow != nil,
      targetBundleId: targetBundleId,
      targetRunning: targetRunning,
      targetHidden: targetHidden,
      onStage: onStage,
      frontmostBundleId: frontBundleId,
      frontmostPid: frontPid,
      window: windowRect
    )

    if !force && payload == lastEmitted {
      return
    }
    lastEmitted = payload

    if let data = try? encoder.encode(payload), let json = String(data: data, encoding: .utf8) {
      print(json)
      fflush(stdout)
    }
  }
}

// MARK: - Entry Point

signal(SIGINT) { _ in exit(0) }
signal(SIGTERM) { _ in exit(0) }

let args = CommandLine.arguments
var excludePid: Int32? = nil
if let idx = args.firstIndex(of: "--exclude-pid"), idx + 1 < args.count {
  excludePid = Int32(args[idx + 1])
}

if args.contains("--list-apps") {
  runListApps(excludePid: excludePid)
  exit(0)
} else if args.contains("--daemon") {
  let daemon = DockDaemon()
  daemon.start()
} else {
  fputs("Usage: rail-window-dock [--list-apps | --daemon] [--exclude-pid PID]\n", stderr)
  exit(1)
}
