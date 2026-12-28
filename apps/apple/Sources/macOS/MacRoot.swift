import AppKit
import PhotosUI
import SwiftUI

/// The root on the Mac: sign-in or the shell, in the theme's colours, in a window with no title bar of its own (the
/// traffic lights sit over the ribbon's left). The shell is the same SwiftUI one the iPad uses (Shared/Shell), which is
/// the web app's desktop look; the window, the main menu and the keyboard are Mac-specific (MacCommands).
struct MacRoot: View {
    @Environment(SessionModel.self) private var session
    let theme = Theme.shared

    var body: some View {
        let scheme: ColorScheme? = theme.mode == .system ? nil : (theme.chrome.isDark ? .dark : .light)
        // Insert > Picture from Photos (MacPhotos): read here so the picker shows when it is asked for.
        let photosShown = MacPhotos.shared.shown
        Group {
            if session.needsEmailCheck {
                CheckEmailScreen()
            } else if session.phase == .signedIn {
                AppShell()
            } else {
                SignInScreen()
            }
        }
        .overlay { SignOutLayer() }
        .frame(minWidth: 960, minHeight: 600)
        .ignoresSafeArea()
        .textFieldStyle(.plain)
        .focusEffectDisabled()
        .background(WindowChrome(background: theme.chrome.bgSidebar))
        .preferredColorScheme(scheme)
        .photosPicker(isPresented: Binding(get: { photosShown }, set: { MacPhotos.shared.shown = $0 }),
                      selection: Binding(get: { [] }, set: { MacPhotos.shared.chose($0) }),
                      maxSelectionCount: 10, matching: .images, preferredItemEncoding: .compatible)
    }
}

/// Configures the hosting NSWindow: transparent title bar over the content (full-size content view), no title, painted in
/// the chrome colour so there is no seam while resizing. The window is dragged by the ribbon's background (`WindowDragArea`),
/// not by any background: with `isMovableByWindowBackground` the SwiftUI content (one non-opaque NSHostingView, so
/// `mouseDownCanMoveWindow` is true everywhere) moved the window instead of the sidebar's resize edge and the tree's drags.
struct WindowChrome: NSViewRepresentable {
    let background: NSColor

    final class Coordinator { var observing = false; var placed = false; var shotArmed = false }
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        DispatchQueue.main.async { configure(view.window, context.coordinator) }
        return view
    }

    func updateNSView(_ view: NSView, context: Context) {
        DispatchQueue.main.async { configure(view.window, context.coordinator) }
    }


    private func configure(_ window: NSWindow?, _ coordinator: Coordinator) {
        guard let window else { return }
        WindowInsets.shared.measureFrom(window)
        if !coordinator.observing {
            coordinator.observing = true
            for name in [NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification, NSWindow.didResizeNotification] {
                NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { note in
                    if let w = note.object as? NSWindow { WindowInsets.shared.measureFrom(w) }
                }
            }
        }
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.styleMask.insert(.fullSizeContentView)
        window.isMovableByWindowBackground = false
        window.backgroundColor = background
        window.minSize = NSSize(width: 960, height: 600)
        // -NVWindowSize WxH (screenshots): the content size, at the top left of the screen's usable area.
        if !coordinator.placed, let size = ShotArgs.windowSize, let screen = window.screen ?? NSScreen.main {
            coordinator.placed = true
            window.setContentSize(NSSize(width: size.width, height: size.height))
            let area = screen.visibleFrame
            window.setFrameOrigin(NSPoint(x: area.minX, y: area.maxY - window.frame.height))
        }
        // -NVSnapshot (Debug, sample data only: store screenshots and the CI look pictures): the app's own windows drawn at 2x
        // into a PNG, whatever the screen's size and whatever else is on the screen.
        if !coordinator.shotArmed, let path = ShotArgs.snapshotPath {
            coordinator.shotArmed = true
            MacShot.arm(window, path: path, after: ShotArgs.snapshotDelay)
        }
        // Corpus preview (CI screenshots): 1024 x 740 at the top left of the screen's usable area, so the whole window is in the shot.
        if !coordinator.placed, UserDefaults.standard.bool(forKey: "previewSignedIn"), let screen = window.screen ?? NSScreen.main {
            coordinator.placed = true
            let area = screen.visibleFrame
            let w = min(1024, area.width), h = min(740, area.height)
            window.setFrame(NSRect(x: area.minX, y: area.maxY - h, width: w, height: h), display: true)
        }
    }
}

extension WindowInsets {
    /// The ribbon starts after the traffic lights: the zoom button's right edge plus a gap; none in full screen.
    func measureFrom(_ window: NSWindow) {
        let inset: CGFloat
        if window.styleMask.contains(.fullScreen) {
            inset = 0
        } else if let zoom = window.standardWindowButton(.zoomButton), zoom.superview != nil {
            inset = zoom.convert(zoom.bounds, to: nil).maxX + 12
        } else {
            inset = 92
        }
        if abs(leading - inset) > 0.5 { leading = inset }
    }
}

/// The ribbon's background on the Mac: drags the window (the title bar is hidden under the ribbon), a double click zooms or
/// minimises as the system setting says, and a click that does not move the window runs `onClick`.
struct WindowDragArea: NSViewRepresentable {
    var onClick: (() -> Void)?

    final class DragView: NSView {
        var onClick: (() -> Void)?
        override var mouseDownCanMoveWindow: Bool { true }
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        /// Not under a menu or sheet (`coversCanvas`): a click there is the menu's catcher's (it closes the menu).
        override func hitTest(_ point: NSPoint) -> NSView? {
            if let window, let superview, CanvasCover.covers(superview.convert(point, to: nil), in: window) { return nil }
            return super.hitTest(point)
        }
        override func mouseDown(with event: NSEvent) {
            guard let window else { return }
            if event.clickCount == 2 {
                let action = UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") ?? "Maximize"
                if action == "Minimize" { window.performMiniaturize(nil) } else if action != "None" { window.performZoom(nil) }
                return
            }
            let before = window.frame.origin
            window.performDrag(with: event)
            if window.frame.origin == before { onClick?() }
        }
    }

    func makeNSView(context: Context) -> DragView {
        let view = DragView()
        view.onClick = onClick
        return view
    }

    func updateNSView(_ view: DragView, context: Context) { view.onClick = onClick }
}

/// Debug pictures (`-NVSnapshot`, ShotArgs): the store screenshots and the CI look pictures. The CI Mac's screen is 1024x768
/// at 1x, smaller than a Mac App Store screenshot (2880x1800). The window is set to -NVWindowSize (content, points) again just
/// before the shot (a window larger than the screen may have been made to fit it) and its whole frame view is drawn at 2x into
/// a bitmap, then the app quits.
///
/// The picture is drawn from the app's own views (`cacheDisplay`), never read from the screen: another app's window, the
/// desktop, the menu bar and notifications cannot be in it, and no Screen Recording permission is needed. The app's other
/// visible windows (a menu, a popover, a sheet in its own window) are drawn over the main one where they lie on it; what
/// lies outside the main window's frame is not in the picture. No file, or an empty one: the app exits with status 3.
enum MacShot {
    static func arm(_ window: NSWindow, path: String, after delay: Double) {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            if let size = ShotArgs.windowSize {
                allowLargerThanScreen(window)
                window.setFrame(NSRect(x: 0, y: 0, width: size.width, height: size.height), display: true)
            }
            // Let SwiftUI lay out the new size before drawing.
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
                guard write(window, to: path) else {
                    FileHandle.standardError.write(Data("NVSnapshot: no picture written to \(path)\n".utf8))
                    exit(3)
                }
                NSApp.terminate(nil)
            }
        }
    }

    /// AppKit keeps a titled window inside the screen's visible frame (`constrainFrameRect`), which on the CI's 1024x768 screen
    /// cut a 1440x900 window to 1440x677. For the shot only (the app quits right after it), the window's own class answers
    /// `constrainFrameRect` with the frame unchanged. (A dynamic subclass, KVO-style, crashed in AppKit's frame code.)
    private static func allowLargerThanScreen(_ window: NSWindow) {
        guard let cls = object_getClass(window) else { return }
        let sel = #selector(NSWindow.constrainFrameRect(_:to:))
        guard let m = class_getInstanceMethod(cls, sel) else { return }
        let keep: @convention(block) (NSWindow, NSRect, NSScreen?) -> NSRect = { _, rect, _ in rect }
        class_replaceMethod(cls, sel, imp_implementationWithBlock(keep), method_getTypeEncoding(m))
    }

    private static func write(_ window: NSWindow, to path: String) -> Bool {
        guard let rep = draw(window) else { return false }
        // The app's other visible windows, back to front, over the main one. Only windows of this app: `NSApp.windows`.
        let others = NSApp.orderedWindows.reversed().filter { $0 !== window && $0.isVisible && $0.frame.intersects(window.frame) }
        if !others.isEmpty, let context = NSGraphicsContext(bitmapImageRep: rep) {
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = context
            for other in others {
                guard let top = draw(other) else { continue }
                let at = NSRect(x: other.frame.minX - window.frame.minX, y: other.frame.minY - window.frame.minY,
                                width: other.frame.width, height: other.frame.height)
                top.draw(in: at, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: false, hints: nil)
            }
            context.flushGraphics()
            NSGraphicsContext.restoreGraphicsState()
        }
        guard let png = rep.representation(using: .png, properties: [:]), !png.isEmpty else { return false }
        do { try png.write(to: URL(fileURLWithPath: path)) } catch { return false }
        FileHandle.standardError.write(Data("NVSnapshot: \(rep.pixelsWide)x\(rep.pixelsHigh) frame \(window.frame), \(others.count) more window(s) -> \(path)\n".utf8))
        return true
    }

    /// One window's frame view (title bar included), drawn by the app itself at 2x.
    private static func draw(_ window: NSWindow) -> NSBitmapImageRep? {
        guard let view = window.contentView?.superview ?? window.contentView else { return nil }
        let bounds = view.bounds
        guard bounds.width >= 1, bounds.height >= 1 else { return nil }
        let scale: CGFloat = 2
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * scale), pixelsHigh: Int(bounds.height * scale),
                                         bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                         bytesPerRow: 0, bitsPerPixel: 0) else { return nil }
        rep.size = bounds.size
        view.cacheDisplay(in: bounds, to: rep)
        return rep
    }
}
