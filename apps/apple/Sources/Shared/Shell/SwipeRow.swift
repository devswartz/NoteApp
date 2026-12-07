import SwiftUI
#if os(iOS)
import UIKit
#endif

/// Swipe actions for a list row on a touch screen (src/components/shell/SwipeRow.tsx): `right` is revealed by swiping right,
/// `left` by swiping left. Past a third of the row's width, letting go does the action; a vertical swipe is the list's own
/// scroll. The actions are reachable another way too (the circle, the task sheet).
///
/// A `destructive` left action (Delete on a page row) works as in Mail and Notes instead: a short swipe left leaves a red
/// Delete button showing at the row's end (a tap on it deletes, a tap on the row or a swipe back closes it), and a long swipe
/// (past half the row) deletes at once. The rows are plain views in a ScrollView/VStack, not a `List`, so `.swipeActions` would
/// do nothing here; the drag below only takes horizontal drags (a vertical one stays the scroll, a long press stays the tree's drag).
struct SwipeRow<Content: View>: View {
    struct Action {
        let label: String
        let icon: String
        /// The success colour (green) or the accent.
        var success = false
        /// Red, and revealed as a button first (see above). Left actions only.
        var destructive = false
        let run: () -> Void
    }

    var right: Action?
    var left: Action?
    var disabled = false
    @ViewBuilder let content: () -> Content
    @State private var dx: CGFloat = 0
    @State private var width: CGFloat = 1
    /// Whether this drag is a horizontal swipe (nil until it has moved far enough to tell).
    @State private var horizontal: Bool?
    @State private var settling = false
    /// A destructive left action's button is showing (the row rests at `-revealWidth`).
    @State private var revealed = false
    let theme = Theme.shared

    private let threshold: CGFloat = 0.32
    private let maximum: CGFloat = 0.85
    /// The red button's width when it rests open, and how far a swipe must go to leave it open.
    private let revealWidth: CGFloat = 88
    private let revealAt: CGFloat = 36
    /// A destructive action runs on letting go past this share of the row (a full swipe).
    private let fullSwipe: CGFloat = 0.5

    private var revealing: Bool { left?.destructive == true }

    var body: some View {
        if disabled || (left == nil && right == nil) {
            content()
        } else {
            let p = theme.chrome
            let action = dx > 0 ? right : dx < 0 ? left : nil
            let armed = abs(dx) > width * (action?.destructive == true ? fullSwipe : threshold)
            ZStack {
                if let action {
                    if action.destructive {
                        destructiveBack(action, armed: armed, p)
                    } else {
                        HStack(spacing: 6) {
                            if dx < 0 { Spacer(minLength: 0) }
                            Icon(action.icon, 18, .white)
                            Text(action.label).font(.web(13, 600)).foregroundStyle(.white)
                            if dx > 0 { Spacer(minLength: 0) }
                        }
                        .padding(.horizontal, 18)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background((action.success ? p.success : p.accentSolid).color.opacity(armed ? 1 : 0.8))
                    }
                }
                content()
                    // VoiceOver: the swipe's actions as named actions on the row.
                    .accessibilityActions {
                        if let left { Button(left.label) { left.run() } }
                        if let right { Button(right.label) { right.run() } }
                    }
                    .background(dx == 0 ? Color.clear : p.bg.color)
                    // While the button shows, a tap on the row closes it (it doesn't open the page).
                    .overlay {
                        if revealed {
                            Color.clear.contentShape(Rectangle()).onTapGesture { close() }
                        }
                    }
                    .offset(x: dx)
            }
            .clipped()
            .background(GeometryReader { g in
                Color.clear
                    .onAppear { width = max(g.size.width, 1) }
                    .onChange(of: g.size.width) { _, w in width = max(w, 1) }
            })
            .modifier(SwipeGesture(changed: dragged, ended: dragEnded))
        }
    }

    /// A horizontal drag moved by `t` (points; vertical drags never get here on iOS 18+, see `SwipeGesture`).
    /// `known`: the recognizer already decided it is horizontal (the UIKit pan).
    private func dragged(_ t: CGSize, known: Bool) {
        if settling { return }
        if horizontal == nil { horizontal = known || abs(t.width) > abs(t.height) * 1.2 }
        guard horizontal == true else { return }
        var next = t.width + (revealed ? -revealWidth : 0)
        if next > 0 && right == nil { next = 0 }
        if next < 0 && left == nil { next = 0 }
        dx = max(-width * maximum, min(width * maximum, next))
    }

    private func dragEnded() {
        let swiped = horizontal == true
        horizontal = nil
        guard swiped, !settling else { return }
        if dx < 0, revealing {
            if abs(dx) > width * fullSwipe {
                fire(left)
            } else if abs(dx) > revealAt {
                revealed = true
                withAnimation(.easeOut(duration: 0.2)) { dx = -revealWidth }
            } else {
                close()
            }
        } else if abs(dx) > width * threshold, let action = dx > 0 ? right : left {
            fire(action)
        } else {
            close()
        }
    }

    /// The red strip behind a row swiped left: the Delete button at its end (tappable while it rests open), the whole strip
    /// once a full swipe is armed.
    private func destructiveBack(_ action: Action, armed: Bool, _ p: Palette) -> some View {
        HStack(spacing: 0) {
            Spacer(minLength: 0)
            Button { fire(action) } label: {
                VStack(spacing: 2) {
                    Icon(action.icon, 17, .white)
                    Text(action.label).font(.web(12.5, 600)).foregroundStyle(.white).lineLimit(1)
                }
                .frame(width: max(revealWidth, -dx), alignment: armed ? .leading : .center)
                .padding(.leading, armed ? 18 : 0)
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("swipe-\(action.label.lowercased())")
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(p.danger.color)
    }

    /// Slide out, then do it and spring back (the row usually changes or goes).
    private func fire(_ action: Action?) {
        guard let action, !settling else { return }
        settling = true
        revealed = false
        withAnimation(.easeOut(duration: 0.16)) { dx = dx > 0 ? width : -width }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.16) {
            action.run()
            withAnimation(.easeOut(duration: 0.2)) { dx = 0 }
            settling = false
        }
    }

    private func close() {
        revealed = false
        withAnimation(.easeOut(duration: 0.2)) { dx = 0 }
    }
}

/// The row's horizontal drag. On iOS 18 and later a UIKit pan that begins only for a mostly horizontal movement and runs
/// alongside the list's scroll: a SwiftUI `DragGesture` on a row inside a ScrollView is cancelled by the scroll view's own pan
/// there, so the row never moved (the swipe-to-delete of bugfix 1b did nothing on the device; caught by SwipeDeleteTests).
/// iOS 17 and the Mac: the SwiftUI drag as before.
private struct SwipeGesture: ViewModifier {
    let changed: (CGSize, Bool) -> Void
    let ended: () -> Void

    func body(content: Content) -> some View {
        #if os(iOS)
        if #available(iOS 18.0, *) {
            // (A UIKit recognizer can only be attached with `.gesture`, which ranks below the content's own gestures: so the content
            // must not be a Button, whose press gesture lasts the whole drag; a tap gesture fails as soon as the finger moves.)
            content.gesture(HorizontalPan(changed: changed, ended: ended))
        } else {
            drag(content)
        }
        #else
        drag(content)
        #endif
    }

    private func drag(_ content: Content) -> some View {
        content.simultaneousGesture(
            DragGesture(minimumDistance: 12)
                .onChanged { changed($0.translation, false) }
                .onEnded { _ in ended() }
        )
    }
}

#if os(iOS)
@available(iOS 18.0, *)
private struct HorizontalPan: UIGestureRecognizerRepresentable {
    let changed: (CGSize, Bool) -> Void
    let ended: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        pan.maximumNumberOfTouches = 1
        return pan
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        switch pan.state {
        case .began, .changed:
            let t = pan.translation(in: pan.view)
            changed(CGSize(width: t.x, height: t.y), true)
        case .ended, .cancelled, .failed:
            ended()
        default:
            break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        /// Only a mostly horizontal movement starts the swipe; a vertical one is left to the scroll view.
        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard let pan = g as? UIPanGestureRecognizer else { return true }
            let v = pan.velocity(in: pan.view)
            if v.x != 0 || v.y != 0 { return abs(v.x) > abs(v.y) * 1.2 }
            // A slow, steady drag can report no velocity yet when the pan begins: decide by the distance moved.
            let t = pan.translation(in: pan.view)
            return abs(t.x) > abs(t.y) * 1.2
        }

        /// Alongside the scroll view's pan (and the tree's long-press drag), never instead of it.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer) -> Bool { false }
    }
}
#endif
