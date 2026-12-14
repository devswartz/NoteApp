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
        // -NVSnapshot (Debug store screenshots): the window drawn at 2x into a PNG, whatever the screen's size.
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

/// Debug store screenshots (`-NVSnapshot`, ShotArgs): the CI Mac's screen is 1024x768 at 1x, smaller than a Mac App Store
/// screenshot (2880x1800). The window is set to -NVWindowSize (content, points) again just before the shot (a window larger
/// than the screen may have been made to fit it) and its whole frame view is drawn at 2x into a bitmap, then the app quits.
enum MacShot {
    static func arm(_ window: NSWindow, path: String, after delay: Double) {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            if let size = ShotArgs.windowSize {
                allowLargerThanScreen(window)
                window.setFrame(NSRect(x: 0, y: 0, width: size.width, height: size.height), display: true)
            }
            // Let SwiftUI lay out the new size before drawing.
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
                write(window, to: path)
                NSApp.terminate(nil)
            }
        }
    }

    /// AppKit keeps a titled window inside the screen's visible frame (`constrainFrameRect`), which on the CI's 1024x768 screen
    /// cut a 1440x900 window to 1440x677. For the shot only, the window's class gets a dynamic subclass whose
    /// `constrainFrameRect` returns the frame unchanged (the way KVO subclasses an object; the window keeps all its behaviour).
    private static func allowLargerThanScreen(_ window: NSWindow) {
        guard let base = object_getClass(window) else { return }
        let name = "NVShotWindow_" + NSStringFromClass(base)
        var sub: AnyClass? = NSClassFromString(name)
        if sub == nil, let made = objc_allocateClassPair(base, name, 0) {
            let sel = #selector(NSWindow.constrainFrameRect(_:to:))
            let keep: @convention(block) (NSWindow, NSRect, NSScreen?) -> NSRect = { _, rect, _ in rect }
            if let m = class_getInstanceMethod(base, sel) {
                class_addMethod(made, sel, imp_implementationWithBlock(keep), method_getTypeEncoding(m))
            }
            objc_registerClassPair(made)
            sub = made
        }
        if let sub { object_setClass(window, sub) }
    }

    private static func write(_ window: NSWindow, to path: String) {
        guard let view = window.contentView?.superview ?? window.contentView else { return }
        let bounds = view.bounds
        let scale: CGFloat = 2
        guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * scale), pixelsHigh: Int(bounds.height * scale),
                                         bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                         bytesPerRow: 0, bitsPerPixel: 0) else { return }
        rep.size = bounds.size
        view.cacheDisplay(in: bounds, to: rep)
        guard let png = rep.representation(using: .png, properties: [:]) else { return }
        try? png.write(to: URL(fileURLWithPath: path))
        FileHandle.standardError.write(Data("NVSnapshot: \(rep.pixelsWide)x\(rep.pixelsHigh) frame \(window.frame) -> \(path)\n".utf8))
    }
}
