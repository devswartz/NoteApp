import NotiveloCore
import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// The native page below its top bar, laid out as the web app's `.page-article` (LOOK.md 4.5):
/// the title and "Edited …" line, then the canvas surface whose origin is 40 pt in from the note
/// area's left edge, so a box at x = 0 has its text under the title. Boxes are `BoxTextView`s
/// (TextKit 2) at their saved positions; the box being edited gets the web's chrome. Rule lines
/// and grid are drawn on the surface. In a UIScrollView for native pan and pinch zoom. Tap a box
/// to edit it through the editor engine (`EditorSession`, one box at a time); tap outside the
/// boxes to stop. A live page redraws on every change, keeping zoom, scroll position and the caret.
struct PageCanvasView: UIViewRepresentable {
    let page: PageSnapshot
    /// Where box editors get the document and send edits; nil: read-only.
    let host: PageEditHost?
    let title: String
    let subline: String
    let palette: Palette
    var decor: [String: TaskDecor] = [:]
    var showAddIcon = false
    /// The page's icon (an emoji), if it has one.
    var icon: String?
    /// The row above the title opens the icon picker here.
    var onIcon: ((CGRect) -> Void)?
    /// The title is a text field when this is set: (page id, new title), on Return or when the field loses focus.
    var onRename: ((String, String) -> Void)?
    /// Phones: boxes stacked in reading order, full width (LOOK.md 3.2).
    var stacked = false
    /// A short message for the user (the shell's toast).
    var notify: ((String) -> Void)?
    /// A tap on a task's circle on a page line (task id); nil: the page's tasks can't be ticked here.
    var onTaskToggle: ((String) -> Void)?
    /// A tap on a task line's chip (flag, due date, assignee, checklist count, open): the task sheet.
    var onTaskChip: ((String, BoxTaskChip.Kind, CGRect) -> Void)?
    /// The ⋯ chip of a task line: its menu, at the chip (window coordinates).
    var onTaskMenu: ((String, CGRect) -> Void)?
    /// False: the page is read only for this person (`PageScrollView.canEdit`).
    var canEdit = true

    func makeUIView(context: Context) -> PageScrollView {
        PageScrollView()
    }

    func updateUIView(_ view: PageScrollView, context: Context) {
        view.stacked = stacked
        view.notify = notify
        view.onTaskToggle = onTaskToggle
        view.onTaskChip = onTaskChip
        view.onTaskMenu = onTaskMenu
        BoxTextRenderer.phoneChips = stacked
        view.onIcon = onIcon
        view.onRename = onRename
        view.canEdit = canEdit
        view.setHeader(title: title, subline: subline, palette: palette, showAddIcon: showAddIcon, icon: icon)
        view.decor = decor
        view.show(page, host: host)
    }
}

final class PageScrollView: UIScrollView, UIScrollViewDelegate {
    /// The surface origin: 40 pt in (the block-handle gutter), and below the article's top padding
    /// (32), icon row (28 + 4), title (36 × 1.2), sub-line (6 + 18.75 + 22) and the canvas padding (14).
    static let originX: CGFloat = 40
    static let originY: CGFloat = 32 + 28 + 4 + 43.2 + 6 + 18.75 + 22 + 14
    private let surface = PageSurfaceView()
    private var ink: InkController!
    private let titleField = UITextView()
    private let titleHint = UILabel()
    private let titleDelegate = TitleFieldDelegate()
    /// The title being typed commits as (page id, title); nil: the title is read-only.
    var onRename: ((String, String) -> Void)? {
        didSet { titleField.isEditable = onRename != nil }
    }
    private var shownTitle = ""
    private var wantedTitle = ""
    private var titleAttrs: [NSAttributedString.Key: Any] = [:]
    private let subLabel = UILabel()
    private let addIcon = UILabel()
    /// Phones: "Add a text box" under the stacked boxes (the web's `.canvas-add-box`, CanvasEditor.tsx), for those who can edit.
    private let addBoxLabel = UILabel()
    private var palette = Palette.light
    private var paletteKey = ""
    /// Where the keyboard was when the page last followed it (`onCaretChange`).
    private var followedCaret: CaretFollow.Mark?
    var decor: [String: TaskDecor] = [:]
    var stacked = false
    /// Phones: the article's padding is 12 20, the title 28 pt.
    static let phoneOriginY: CGFloat = 12 + 44 + 4 + 33.6 + 6 + 18.75 + 22 + 6
    /// The page's icon, shown large (56 pt, 44 on phones, line 1.1, padding 2) in the row above the title: that row is taller
    /// than the empty one (28 pt, 44 on phones), so the title and the page's origin move down with it (`.page-icon-row`).
    private var icon: String?
    /// The icon row was tapped (its frame in this view's coordinates): the shell opens the icon picker there.
    var onIcon: ((CGRect) -> Void)?
    private var headerShift: CGFloat {
        guard icon != nil else { return 0 }
        return (stacked ? 44 * 1.1 + 4 : 56 * 1.1 + 4) - (stacked ? 44 : 28)
    }
    private var originYNow: CGFloat { Self.originY + headerShift }
    private var phoneOriginNow: CGFloat { Self.phoneOriginY + headerShift }
    private var shownID: String?
    private var shownTasks: [String: TaskLine] = [:]
    private var shownTitles: [String: String] = [:]
    private var shownDecor: [String: TaskDecor] = [:]
    private var settings: PageSettings?
    private var boxes: [PageBox] = []
    /// PDF printouts: page images under the boxes and the ink (`PrintoutLayer`).
    private let printoutLayer = PrintoutLayer()
    private var boxViews: [String: BoxTextView] = [:]
    private var editors: [String: BoxEditor] = [:]
    private weak var host: PageEditHost?
    private weak var editing: BoxTextView?
    private var opening: String?
    private var needsInk = false
    private var demoDone = false
    private var lookDone = false
    private var laidOutWidth: CGFloat = 0
    private let singleTap = UITapGestureRecognizer()
    private let menu = SuggestionMenuView()
    private weak var menuOwner: BoxTextView?
    private let doubleTap = UITapGestureRecognizer()
    private let boxPan = BoxDragRecognizer()
    /// A long press on the text of a box that is not being edited: edit it with the word under the finger selected (the
    /// standard iOS long press). Never selects the whole box: that is the box's top bar or edge (`boxMenuZone`).
    private let textPress = TextPressRecognizer()
    private let toolbar = FloatingToolbarView()
    private let pickBar = PickBarView()
    private let blockHandle = UIImageView()
    private let dropLine = UIView()
    /// The line drag's indicator extras: the ring at the line's start and the hint at its end (`LineDrop`).
    private let dropRing = UIView()
    private let dropHint = UILabel()
    /// The offset of the block being dragged by its handle (nil: no drag).
    private var blockFrom: Int?
    private let linkEditor = LinkEditorView()
    var notify: ((String) -> Void)?
    var onTaskToggle: ((String) -> Void)?
    var onTaskChip: ((String, BoxTaskChip.Kind, CGRect) -> Void)?
    var onTaskMenu: ((String, CGRect) -> Void)?
    private var geometry: BoxGeometryStore = LocalBoxGeometry()
    private var needsGeometry = true
    private var lastPage: PageSnapshot?
    private var lastCommit = Date.distantPast
    /// The boxes as the page document has them (before local changes).
    private var pageBoxes: [PageBox] = []
    private enum Drag {
        case move(id: String, start: CGPoint, x: Double, y: Double), resize(id: String, start: CGPoint, w: Double)
        /// A resize handle of the selected image (the shape stays: `aspect` is height over width).
        case image(id: String, handle: ImageHandle, start: CGPoint, w: CGFloat, aspect: CGFloat, maxW: CGFloat)
        /// A column edge of the edited box's table (`w` is the column's width when the drag began).
        case column(id: String, col: Int, start: CGPoint, w: CGFloat)
    }
    private var drag: Drag?
    /// The box selected as a whole (tap its top bar, or the context menu): the accent outline, and Delete, Cmd-C/X/V/D act on it.
    private var selected: String?
    /// The image being resized: the width last sent to the engine and the one the finger is at.
    private var imageSent: (at: Date, width: CGFloat) = (.distantPast, 0)
    private var imageWanted: CGFloat = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        delegate = self
        syncZoomMode()
        alwaysBounceVertical = true
        // Dragging the page down pulls the keyboard away with the finger (Notes, Messages); no Done button, and a tap on empty
        // space still places the caret or starts a box.
        keyboardDismissMode = .interactive
        backgroundColor = .clear
        contentInsetAdjustmentBehavior = .never
        surface.contentMode = .redraw
        surface.isOpaque = false
        surface.backgroundColor = .clear
        addSubview(surface)
        ink = InkController(scroll: self, surface: surface)
        // The line menu and the note bulk bar reach the boxes through here (TaskModel.swift).
        TaskLineHub.edit = { [weak self] id, work in self?.editTask(id, work) }
        TaskLineHub.pageTaskIds = { [weak self] in self?.boxViews.values.sorted { $0.frame.minY < $1.frame.minY }.flatMap { $0.taskIds() } ?? [] }
        publishAddBox()
        ink.notify = { [weak self] in self?.notify?($0) }
        ink.session.pasteImage = { [weak self] p in self?.pasteImageFromInk(at: p) }
        PageHistory.shared.notify = { [weak self] in self?.notify?($0) }
        PageHistory.shared.beginStep = { [weak self] in self?.beginHistoryStep() }
        surface.onReorder = { [weak self] in self?.ink.layout() }
        NotificationCenter.default.addObserver(self, selector: #selector(inkToolChanged), name: InkTool.changed, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(pickModeChanged), name: PickMode.changed, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(revealRequested(_:)), name: CanvasNav.revealNote, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(taskRevealRequested(_:)), name: TaskFlash.revealNote, object: nil)
        subLabel.numberOfLines = 1
        titleField.isScrollEnabled = false
        titleField.backgroundColor = .clear
        titleField.textContainerInset = .zero
        titleField.textContainer.lineFragmentPadding = 0
        titleField.returnKeyType = .next
        titleField.autocapitalizationType = .sentences
        titleField.isEditable = false
        titleField.delegate = titleDelegate
        titleDelegate.owner = self
        titleHint.numberOfLines = 1
        titleHint.isUserInteractionEnabled = false
        surface.addSubview(titleField)
        surface.addSubview(titleHint)
        surface.addSubview(subLabel)
        surface.addSubview(addIcon)
        addBoxLabel.isHidden = true
        surface.addSubview(addBoxLabel)
        doubleTap.addTarget(self, action: #selector(toggleZoom(_:)))
        doubleTap.numberOfTapsRequired = 2
        addGestureRecognizer(doubleTap)
        singleTap.addTarget(self, action: #selector(tapped(_:)))
        singleTap.require(toFail: doubleTap)
        addGestureRecognizer(singleTap)
        addInteraction(UIDropInteraction(delegate: self))
        boxPan.addTarget(self, action: #selector(panned(_:)))
        boxPan.maximumNumberOfTouches = 1
        // Fails at touch-down unless the touch starts on the edited box's bar or width handle: otherwise it
        // recognized every swipe (even with `gestureRecognizerShouldBegin` returning false) and the page never scrolled.
        boxPan.accepts = { [weak self] touch in
            guard let self else { return false }
            return self.moveHit(touch.location(in: self.surface)) != nil
        }
        addGestureRecognizer(boxPan)
        textPress.addTarget(self, action: #selector(textPressed(_:)))
        textPress.minimumPressDuration = 0.45
        textPress.accepts = { [weak self] touch in
            guard let self else { return false }
            return self.pressTarget(touch.location(in: self.surface)) != nil
        }
        addGestureRecognizer(textPress)
        setUpPicturePress()
        addInteraction(UIContextMenuInteraction(delegate: self))
        addInteraction(linkBubble)
        // The page's own pan never waits on the box pan; `gestureRecognizerShouldBegin` and the box pan failing
        // at touch-down keep them apart: a pan that starts on a box's bar or handle is the box's.
        isScrollEnabled = true
        isUserInteractionEnabled = true
        accessibilityIdentifier = "page-scroll"
        titleField.accessibilityIdentifier = "page-title"
        toolbar.isHidden = true
        toolbar.onCommand = { [weak self] name, args in
            EditorFocus.shared.run(name, args)
            self?.updateToolbar()
        }
        toolbar.onLink = { [weak self] in self?.showLinkEditor() }
        toolbar.onComment = { [weak self] in self?.startComment() }
        toolbar.onTable = { EditorFocus.shared.onTableMenu?() }
        toolbar.onCodeLanguage = { EditorFocus.shared.onCodeMenu?() }
        toolbar.onTaskMenu = { EditorFocus.shared.onTaskMenu?() }
        NotificationCenter.default.addObserver(self, selector: #selector(commentsChanged), name: CommentsModel.changed, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(fullWidthChanged), name: FullWidth.changed, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(commentUnset(_:)), name: CommentsModel.unset, object: nil)
        EditorFocus.shared.onLink = { [weak self] in self?.showLinkEditor() }
        linkEditor.onApply = { [weak self] text, address in self?.applyLink(text: text, address: address) }
        linkEditor.onRemove = { [weak self] in self?.removeLink() }
        linkEditor.onOpen = { href in
            if let url = LinkURL.openable(href) { UIApplication.shared.open(url) }
        }
        linkEditor.onCancel = { [weak self] in self?.hideLinkEditor(refocus: true) }
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardChanged(_:)),
                                               name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardChanged(_:)),
                                               name: UIResponder.keyboardWillHideNotification, object: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit { EditorFocus.shared.withdrawAddBox(self) }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            PickMode.set(false); PageBottom.y = nil   // the page closed: leave "Select lines"
            // Leaving the page puts the keyboard away.
            stopEditing()
            _ = titleField.resignFirstResponder()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        placePickBar()
        if abs(bounds.width - laidOutWidth) > 0.5 {
            laidOutWidth = bounds.width
            relayout()
        }
    }

    // MARK: Showing the page

    /// The title (36/1.2, 700, −0.025 em; "Untitled" in `--border-strong` when empty) and the
    /// "Edited …" line (12.5 muted).
    func setHeader(title: String, subline: String, palette: Palette, showAddIcon: Bool, icon: String?) {
        let iconChanged = self.icon != icon
        self.icon = icon
        let key = "\(palette.isDark)-\(palette.bg.hashValue)-\(palette.textMuted.hashValue)"
        if key != paletteKey {
            paletteKey = key
            self.palette = palette
            ink.dark = palette.isDark
            ink.accent = palette.accent
            for view in boxViews.values {
                view.palette = palette
                view.rerender()
            }
            surface.ruleColor = palette.pageRule
            surface.setNeedsDisplay()
        }
        let titleSize: CGFloat = stacked ? 28 : 36
        let titleLine = titleSize * 1.2
        let titleFont = WebType.ui(titleSize, 700)
        let style = NSMutableParagraphStyle()
        style.minimumLineHeight = titleLine
        style.maximumLineHeight = titleLine
        let titleAttributes: [NSAttributedString.Key: Any] = [
            .font: titleFont, .kern: -0.025 * titleSize, .paragraphStyle: style,
            .foregroundColor: palette.text,
            .baselineOffset: (titleLine - titleFont.lineHeight) / BoxTextRenderer.baselineDivisor,
        ]
        titleField.typingAttributes = titleAttributes
        titleAttrs = titleAttributes
        wantedTitle = title
        titleField.tintColor = palette.accent
        // What the person is typing is not overwritten by a refresh.
        if !titleField.isFirstResponder {
            shownTitle = title
            titleField.attributedText = NSAttributedString(string: title, attributes: titleAttributes)
        }
        var hintAttributes = titleAttributes
        hintAttributes[.foregroundColor] = palette.borderStrong
        titleHint.attributedText = NSAttributedString(string: "Untitled", attributes: hintAttributes)
        titleHint.isHidden = !titleField.text.isEmpty
        subLabel.attributedText = NSAttributedString(string: subline, attributes: [.font: WebType.ui(12.5), .foregroundColor: palette.textMuted])
        if let icon, !icon.isEmpty {
            let size: CGFloat = stacked ? 44 : 56
            let style = NSMutableParagraphStyle()
            style.minimumLineHeight = size * 1.1
            style.maximumLineHeight = size * 1.1
            addIcon.attributedText = NSAttributedString(string: icon, attributes: [.font: UIFont.systemFont(ofSize: size), .paragraphStyle: style])
            addIcon.isHidden = false
        } else if showAddIcon {
            let s = NSMutableAttributedString()
            if let icon = UIImage.lucide("face-slightly-smiling-plus", size: 15, color: palette.textMuted) {
                let a = NSTextAttachment(image: icon)
                a.bounds = CGRect(x: 0, y: -2.5, width: 15, height: 15)
                s.append(NSAttributedString(attachment: a))
            }
            s.append(NSAttributedString(string: "  Add icon", attributes: [.font: WebType.ui(13, 500), .foregroundColor: palette.textMuted]))
            addIcon.attributedText = s
            addIcon.isHidden = false
        } else {
            addIcon.isHidden = true
        }
        layoutHeader()
        if iconChanged, shownID != nil { relayout() }
    }

    /// The title field changed text: the hint and the height follow.
    fileprivate func titleChanged() {
        titleHint.isHidden = !titleField.text.isEmpty
        layoutHeader()
    }

    /// Focus left the title: save it if it changed.
    fileprivate func titleEnded() {
        let text = titleField.text.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
        titleHint.isHidden = !text.isEmpty
        guard let id = shownID, text != shownTitle else { return }
        shownTitle = text
        onRename?(id, text)
    }

    /// Return in the title moves into the first box (the web's `onEnter`).
    fileprivate func titleReturned() {
        _ = titleField.resignFirstResponder()
        guard writeHost != nil, let first = boxes.min(by: { ($0.y, $0.x) < ($1.y, $1.x) }), let view = boxViews[first.id] else { return }
        beginEditing(view, at: nil)
    }

    private func layoutHeader() {
        let left = stacked ? 20 : Self.originX + BoxTextView.pad.left
        let width = max(bounds.width / max(zoomScale, 0.01) - left - (stacked ? 20 : 40), 100)
        let titleSize = titleField.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let top: CGFloat = stacked ? 12 : 32
        let iconRow: CGFloat = (stacked ? 44 : 28) + headerShift
        titleField.frame = CGRect(x: left, y: top + iconRow + 4, width: width, height: max(titleSize.height, stacked ? 33.6 : 43.2))
        titleHint.frame = titleField.frame
        subLabel.frame = CGRect(x: left, y: titleField.frame.maxY + 6, width: width, height: 18.75)
        addIcon.frame = CGRect(x: left - (icon != nil ? 4 : (stacked ? 0 : 8)), y: top, width: icon != nil ? 240 : 160, height: iconRow)
    }

    func show(_ page: PageSnapshot, host: PageEditHost?) {
        Self.current = self
        if page.id != shownID {
            // A title being typed on the page that closes is saved to that page.
            if titleField.isFirstResponder {
                _ = titleField.resignFirstResponder()
                shownTitle = wantedTitle
                titleField.attributedText = NSAttributedString(string: wantedTitle, attributes: titleAttrs)
                titleHint.isHidden = !wantedTitle.isEmpty
            }
            stopEditing()
            boxViews.values.forEach { $0.removeFromSuperview() }
            boxViews = [:]
            editors = [:]
            shownID = page.id
            pictureIds = []
            ink.reset()
            needsInk = true
            needsGeometry = true
            hideToolbar()
            demoDone = false
            lookDone = false
            zoomScale = 1
            contentOffset = .zero
            // Setting the zoom scale makes UIScrollView re-check zooming (it turns its pinch back on): lock the range again.
            syncZoomMode()
        }
        if self.host !== host {
            self.host = host
            publishAddBox()
            host?.onRemoteChange = { [weak self] in self?.remoteChanged() }
            host?.onCursors = { [weak self] list in self?.setRemoteCursors(list) }
            host?.onSynced = { [weak self] in
                self?.reopenStaleEditors()
                self?.ink.reload()
            }
            ink.host = host
            needsInk = true
            needsGeometry = true
        }
        if needsGeometry {
            needsGeometry = false
            let store: BoxGeometryStore
            if let host, host.savesBoxes { store = LiveBoxGeometry(host: host) } else { store = LocalBoxGeometry() }
            store.onFailure = { [weak self] id, message in self?.boxFailed(id, message) }
            geometry = store
        }
        lastPage = page
        printoutLayer.set(page.printouts, on: surface)
        let tasksChanged = page.tasks != shownTasks || page.pageTitles != shownTitles || decor != shownDecor
        // Selection mode came on: editing stops (no caret or keyboard, no title field taking first responder and selecting
        // its title); task lines can't be edited until it ends.
        let selectingNow = decor.values.contains { $0.selecting }
        if selectingNow, !shownDecor.values.contains(where: { $0.selecting }), editing != nil { stopEditing(drop: false) }
        shownTasks = page.tasks
        shownTitles = page.pageTitles
        shownDecor = decor
        settings = page.info.settings
        let shown = page.boxes
        let contentOf = Dictionary(shown.map { ($0.box.id, $0.content) }, uniquingKeysWith: { a, _ in a })
        pageBoxes = shown.map { $0.box }
        let merged = geometry.apply(to: pageBoxes)
        boxes = merged

        var seen = Set<String>()
        for box in merged {
            let id = box.id
            seen.insert(id)
            let view = boxViews[id] ?? makeBoxView(id)
            view.tasks = page.tasks
            view.pageTitles = page.pageTitles
            view.pageChoices = page.pageChoices
            view.people = page.people
            view.decor = decor
            view.ruled = settings?.rules == "lines" || settings?.rules == "grid"
            view.setWidth(width(of: box))
            if view.editor == nil {
                view.show(content: contentOf[id] ?? [])
            }
            if tasksChanged { view.rerender() }
        }
        for (id, view) in boxViews where !seen.contains(id) {
            // The box was deleted (by someone else): stop editing it.
            if view === editing { stopEditing() }
            view.removeFromSuperview()
            boxViews[id] = nil
            editors[id] = nil
        }
        relayout()
        refreshPictureBoxes()
        ink.drawingAllowed = !stacked && canEdit
        if needsInk {
            needsInk = false
            ink.reload()
        }
        runDemoIfAsked()
        runLookIfAsked()
    }

    /// A box's y as stored, or on a page with rule lines or a grid its nearest whole line (as the web draws it, CanvasEditor
    /// `drawn`), so a box placed before the lines were turned on still has its text on them.
    private func storedY(_ box: PageBox) -> CGFloat {
        CGFloat(RuleSnap.y(box.y, rules: settings?.rules))
    }

    /// A box's drawn width: wide boxes span the visible note area minus 40 pt on each side.
    private func width(of box: PageBox) -> CGFloat {
        if stacked { return max((bounds.width > 0 ? bounds.width : 390) - 18, 120) }
        // A picture box is laid out wide enough for its picture; the canvas cuts it down to the picture (`pictureFrame`).
        if !box.wide, pictureIds.contains(box.id) { return PictureMoves.layoutWidth }
        // Full width stretches only wide boxes (as on Windows): a box sized by hand keeps its width.
        guard box.wide else { return CGFloat(box.w) }
        let visible = (bounds.width > 0 ? bounds.width : 900) / max(zoomScale, 0.01)
        return max(visible - Self.originX - 40, 120)
    }

    private func makeBoxView(_ id: String) -> BoxTextView {
        let view = BoxTextView(boxId: id)
        view.palette = palette
        view.onHeightChange = { [weak self] box in
            self?.relayout()
            self?.pictureBoxEmptied(box)
        }
        view.onPictureMenu = { [weak self] box, m in self?.pictureMenuActions(box, m) ?? [] }
        view.onEscape = { [weak self] box in
            guard let self, self.writeHost != nil, !self.stacked else { return }
            self.select(box.boxId)
            // An empty box goes when it is left: nothing is left to select.
            if self.boxViews[box.boxId] == nil { self.select(nil) }
        }
        view.onMenu = { [weak self] box, content in self?.showMenu(box, content) }
        view.onLinkKey = { [weak self] in self?.showLinkEditor() }
        view.onCaretChange = { [weak self] box in
            // Only a caret that moved (or a title that took the keyboard) is followed: ticking a task or a checklist item draws
            // the box again with the caret where it was, and the page keeps its scroll (`CaretFollow.follows`).
            if let self, box === self.editing {
                let now = box.viewSelectionNow.map { CaretFollow.Mark(box: box.boxId, anchor: $0.anchor, head: $0.head, title: box.focusedTitleId) }
                if let now, CaretFollow.follows(last: self.followedCaret, now: now) { self.keepCaretVisible(box) }
                self.followedCaret = now
            }
            if box === self?.editing {
                EditorFocus.shared.refreshTable()
                if let s = box.viewSelectionNow { self?.host?.setLocalCursor(boxId: box.boxId, anchor: s.anchor, head: s.head) }
            }
            if box === self?.editing {
                self?.updateToolbar()
            }
        }
        boxViews[id] = view
        view.remoteCursors = remoteCursorList.filter { $0.boxId == id }
        surface.addSubview(view)
        return view
    }

    /// Box frames, the surface and the content size from the boxes' geometry and their text's
    /// height. Works at any zoom (the surface is sized through bounds and center).
    private var relaying = false
    /// Each placed box's drawn y (page coordinates) from the last layout: its stored y, or lower when pushed (`PushDown`).
    private var drawnY: [String: CGFloat] = [:]
    /// The page's picture boxes (core's `pictureBoxIds()`, read after each `show`): drawn without a frame, sized to the picture
    /// (docs/design/images.md phase B; the extension at the end of the file).
    private var pictureIds: Set<String> = []
    /// Counts the picture-box reads, so only the latest one is kept.
    private var pictureReads = 0
    /// A long press on a picture, then a drag: moves it (`picturePressed`).
    private let picturePress = TextPressRecognizer()
    /// The picture drag under way: the picture, its box, where it started and what follows the finger.
    private var pictureDrag: PictureDrag?

    private func relayout() {
        guard !relaying else { return }
        relaying = true
        defer { relaying = false }
        let ox = Self.originX, oy = originYNow
        var maxX: CGFloat = 0, maxY: CGFloat = 0
        var frames: [(String, CGRect, Double)] = []
        var separators: [CGFloat] = []
        // Phones: one under the other, padding 12 0, a hairline between (text 20 pt in).
        // The first of several boxes has 9 pt more above it than a lone box (a page's text).
        var y = phoneOriginNow - BoxTextView.pad.top + (boxes.count > 1 ? 9 : 0)
        // Placed layout: a wide box squeezed by a narrow window pushes the boxes under it down (view only, `PushDown`).
        var placed: [PushDown.Box] = []
        if !stacked {
            for box in boxes {
                guard let view = boxViews[box.id] else { continue }
                let w = width(of: box)
                view.setWidth(w)
                placed.append(PushDown.Box(id: box.id, x: CGFloat(box.x), y: storedY(box), w: w, h: view.contentHeight, squeezed: box.wide && w < CGFloat(box.w)))
            }
        }
        drawnY = LookData.state == "page-wide-column-before" ? [:] : PushDown.ys(placed) // the look shot of the old layout
        for box in boxes {
            guard let view = boxViews[box.id] else { continue }
            let w = width(of: box)
            view.setWidth(w)
            let frame: CGRect
            if stacked {
                frame = CGRect(x: 20 - BoxTextView.pad.left, y: y, width: w, height: view.contentHeight)
                separators.append(frame.maxY + 12)
                y = frame.maxY + 12 + 1 + 5
            } else {
                let placed = CGRect(x: ox + CGFloat(box.x), y: oy + (drawnY[box.id] ?? storedY(box)), width: w, height: view.contentHeight)
                // A picture box: the picture's top-left at the box's place, the box as wide and tall as the picture.
                frame = box.wide ? placed : (pictureFrame(view, at: placed.origin) ?? placed)
            }
            frames.append((box.id, frame, stacked ? 0 : box.z))
            maxX = max(maxX, frame.maxX)
            maxY = max(maxY, frame.maxY)
        }
        if !stacked, let corner = printoutLayer.layout(origin: CGPoint(x: ox, y: oy)) {
            maxX = max(maxX, corner.x)
            maxY = max(maxY, corner.y)
        }
        PageBottom.y = stacked || boxes.isEmpty ? nil : Double(maxY - oy)
        // Phones: "Add a text box" (margin-top 4, a hairline, padding-top 14; the button's own padding 4 8 4 2).
        let showAddBox = stacked && writeHost != nil && onRename != nil
        addBoxLabel.isHidden = !showAddBox
        if showAddBox {
            addBoxLabel.attributedText = addBoxText()
            let fit = addBoxLabel.sizeThatFits(CGSize(width: 400, height: 60))
            let top = separators.last.map { $0 + 1 + 14 - 4 } ?? phoneOriginNow
            addBoxLabel.frame = CGRect(x: 20 - 2, y: top, width: fit.width + 10, height: fit.height + 8)
            maxY = max(maxY, addBoxLabel.frame.maxY)
        }
        // Phones: printed PDF pages full width under the boxes (no ink there, as for the rest of the stacked layout).
        if stacked, !printoutLayer.isEmpty {
            let visibleW = max(bounds.width > 0 ? bounds.width : 390, 160)
            maxY = printoutLayer.layoutStacked(top: maxY + 16, left: 20, width: visibleW - 40)
        }
        surface.separators = separators
        surface.separatorColor = palette.border
        surface.separatorInset = 20
        for (id, frame, _) in frames.sorted(by: { $0.2 < $1.2 }) { // stacking order: higher z in front
            guard let view = boxViews[id] else { continue }
            view.frame = frame
            surface.bringSubviewToFront(view)
        }
        if let editing { surface.bringSubviewToFront(editing) }
        ink.origin = stacked ? CGPoint(x: 0, y: phoneOriginNow) : CGPoint(x: ox, y: oy)
        ink.layout()
        let visible = CGSize(width: max(bounds.width, 1) / max(zoomScale, 0.01), height: max(bounds.height, 1) / max(zoomScale, 0.01))
        let size = stacked
            ? CGSize(width: visible.width, height: max(maxY + visible.height * 0.4, visible.height))
            : CGSize(width: max(maxX + 240, visible.width), height: max(maxY + 320, oy + 320, visible.height))
        surface.bounds = CGRect(origin: .zero, size: size)
        surface.center = CGPoint(x: size.width * zoomScale / 2, y: size.height * zoomScale / 2)
        if let settings { surface.configure(rules: settings.rules, originY: oy) }
        contentSize = CGSize(width: size.width * zoomScale, height: size.height * zoomScale)
        printoutLayer.palette = palette
        loadPrintouts()
        layoutHeader()
        applySelection()
        contentMaxY = maxY
        reportContentBottom()
    }

    /// The bottom of the boxes (and "Add a text box") in the surface, from the last layout.
    private var contentMaxY: CGFloat = 0

    /// Tell the template picker where the content ends on screen (zoom and scroll applied), so it sits below it (`TemplateSpot`).
    /// After the current SwiftUI update: this runs inside `updateUIView` too.
    private func reportContentBottom() {
        guard let id = shownID else { return }
        let bottom = contentMaxY * zoomScale - contentOffset.y
        DispatchQueue.main.async { TemplateSpot.shared.set(pageId: id, bottom: bottom) }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        reportContentBottom()
        loadPrintouts()
    }

    /// Fetch the printed pages near what is on screen (surface coordinates), drop the far ones' pictures.
    private func loadPrintouts() {
        guard !printoutLayer.isEmpty else { return }
        let z = max(zoomScale, 0.01)
        printoutLayer.load(visible: CGRect(x: contentOffset.x / z, y: contentOffset.y / z, width: max(bounds.width, 1) / z, height: max(bounds.height, 1) / z))
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { surface }

    /// Typing mode: whatever started a zoom (a recognizer UIKit turned back on), the page stays at 100%.
    func scrollViewDidZoom(_ scrollView: UIScrollView) {
        guard !ZoomPolicy.allowsZoom(inking: InkTool.shared.inking), abs(zoomScale - 1) > 0.001 else { return }
        zoomScale = 1
    }

    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) { updateToolbar() }
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { CanvasNav.shared.userMoved() }

    // MARK: Editing

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        if pickBar.superview != nil, pickBar.frame.contains(tap.location(in: self)) { return }
        // With a pen tool chosen a finger only scrolls and zooms: it neither creates nor opens boxes.
        if InkTool.shared.inking { return }
        let p = tap.location(in: surface)
        // A printout's chip: open the original PDF.
        if let printout = printoutLayer.chip(at: p) {
            PrintoutLayer.openOriginal(printout)
            return
        }
        if !blockHandle.isHidden, blockHandle.frame.insetBy(dx: -8, dy: -8).contains(p) { return }
        // Selection mode (the Task menu's "Select tasks", a phone's long-press): a tap anywhere on a task line picks it or
        // lets it go; the title doesn't take the keyboard, the tick doesn't complete, chips don't open.
        if let page = MediaHub.shared.pageId, NoteTasks.shared.selectMode(on: page) {
            for view in boxViews.values {
                if let id = view.taskLine(at: view.convert(p, from: surface)) {
                    // Shift-tap (a hardware keyboard): every line from the one toggled last.
                    if tap.modifierFlags.contains(.shift), let all = TaskLineHub.pageTaskIds?() {
                        NoteTasks.shared.extend(to: id, in: all, page: page)
                    } else {
                        NoteTasks.shared.toggle(id, page: page)
                    }
                    return
                }
            }
        }
        // The icon row ("Add icon", or the icon): the shell's icon picker.
        if !addIcon.isHidden, host != nil, let onIcon, addIcon.frame.insetBy(dx: -6, dy: -4).contains(p) {
            let r = convert(addIcon.frame, from: surface)
            onIcon(CGRect(x: r.minX - contentOffset.x, y: r.minY - contentOffset.y, width: r.width, height: r.height))
            return
        }
        if !addBoxLabel.isHidden, addBoxLabel.frame.insetBy(dx: -6, dy: -8).contains(p) {
            addBoxBelow()
            return
        }
        // A task's fold arrow (in the gutter, outside the box's own frame).
        for view in boxViews.values {
            if let id = view.foldTask(at: view.convert(p, from: surface)) {
                BoxTextRenderer.toggleCollapsed(id)
                view.rerender()
                return
            }
        }
        // A task's circle: ticks or unticks it.
        if let onTaskToggle {
            for view in boxViews.values {
                if let id = view.taskCircle(at: view.convert(p, from: surface)) {
                    // Selection mode (a phone's "Select"): the circle picks the line instead of ticking it.
                    if NoteTasks.shared.selecting, let page = MediaHub.shared.pageId {
                        NoteTasks.shared.toggle(id, page: page)
                        return
                    }
                    onTaskToggle(id)
                    return
                }
            }
        }
        // A checklist item's box (drawn, not a control): ticks or unticks the item, as the web's checkbox does. The caret
        // doesn't move, the keyboard doesn't come up, and a box being edited stays so. Only where the page can be edited.
        for view in boxViews.values {
            if let offset = view.checkbox(at: view.convert(p, from: surface)) {
                guard writeHost != nil, onTaskToggle != nil else { return }
                withEngine(view) { box in
                    if box.taskCall({ $0.toggleChecked(offset: UInt32(offset)) }) == true { Haptics.tap() }
                }
                return
            }
        }
        // A chip on a task line: the row is one picture, so its buttons are found by where BoxRender drew them.
        for view in boxViews.values {
            if let chip = view.taskChip(at: view.convert(p, from: surface)) {
                if chip.kind == .more {
                    onTaskMenu?(chip.id, view.convert(chip.rect, to: nil))
                    return
                }
                taskChipTapped(view, chip.id, chip.kind, rect: view.convert(chip.rect, to: nil))
                return
            }
        }
        if linkEditor.isShown { hideLinkEditor(refocus: false) }
        // The top bar of a box that is not being edited selects the whole box.
        if host != nil, !stacked, let id = barHit(p) {
            select(id)
            return
        }
        if selected != nil { select(nil) }
        // A plain tap drops the picked lines; with Cmd held (a hardware keyboard) a tap picks the line (Picks.swift).
        // The page menu's "Select lines" (an iPad without a keyboard) makes every tap a pick.
        let picking = (tap.modifierFlags.contains(.command) || PickMode.on) && !stacked && host != nil
        if !picking, let any = boxViews.values.first { PagePicks.clearAll(any) }
        if PickMode.on, picking, box(at: p) == nil { return }
        // Well right of a picture: a new box there, not the caret after the picture (docs/design/images.md phase A).
        if !picking, tap.modifierFlags.intersection([.shift, .command, .alternate, .control]).isEmpty,
           !toolbar.covers(tap.location(in: self)), besideImageTapped(p) { return }
        guard let box = box(at: p) else {
            if editing != nil || stacked || writeHost == nil || p.y < originYNow || toolbar.covers(tap.location(in: self)) {
                stopEditing()
            } else {
                createBox(at: p)
            }
            return
        }
        // A tap on a link (an address or a page pill) opens it, in the box being edited too (Devon: links didn't open on the
        // iPhone): the browser, or here for a page pill or a link into the app. A long press has Open, Copy link, Edit link
        // (the context menu); a tap just before or after the link puts the caret there to edit its text.
        if !picking, let hit = box.linkTarget(at: tap.location(in: box)) {
            Haptics.tap()
            PageLinkActions.follow(hit.target)
            return
        }
        if picking {
            let local = tap.location(in: box)
            beginEditing(box, at: local) { [weak box] in
                guard let box else { return }
                let o = box.offset(at: local)
                PagePicks.commit(box, at: o)
                PagePicks.toggleLine(box, at: o)
            }
            return
        }
        // Text with a comment: its thread opens in the comments panel (the editing carries on).
        if let thread = box.commentThread(at: tap.location(in: box)) { CommentsModel.shared.focus(thread) }
        beginEditing(box, at: tap.location(in: box))
    }

    /// "Add checklist" puts an empty checklist at the top of the task's notes (the core's `addChecklist`), editing the box;
    /// the checklist count folds or unfolds the task's notes; the date, flag and avatar open their picker at the chip and the
    /// expand icon opens the task's panel (`PageScreen`; Devon's task-row spec: only the expand icon opens the panel).
    private func taskChipTapped(_ box: BoxTextView, _ id: String, _ kind: BoxTaskChip.Kind, rect: CGRect) {
        if kind == .addSubtask {
            // A new empty subtask line at the end of the task's notes, its title focused (the web's ListTree button).
            guard writeHost != nil, onTaskToggle != nil else { return }
            if BoxTextRenderer.collapsedTasks.contains(id) { BoxTextRenderer.toggleCollapsed(id) }
            beginEditing(box, at: nil) { [weak box] in
                guard let box else { return }
                if box.taskCall({ $0.addSubtask(parentTaskId: id) }) == nil { box.rerender() }
            }
            return
        }
        if kind == .checklist {
            BoxTextRenderer.toggleCollapsed(id)
            box.rerender()
            return
        }
        guard kind == .addChecklist else {
            onTaskChip?(id, kind, rect)
            return
        }
        // Editing tasks is allowed where ticking them is (a page that saves, not a viewer).
        guard writeHost != nil, onTaskToggle != nil else { return }
        if BoxTextRenderer.collapsedTasks.contains(id) { BoxTextRenderer.toggleCollapsed(id) }
        beginEditing(box, at: nil) { [weak box] in
            guard let box else { return }
            if !box.command("addChecklist", "{\"id\":\"\(id)\"}") { box.rerender() }
        }
    }

    // MARK: Task lines (TaskModel.swift)

    /// Run `work` on the session of the box holding task `id`, editing that box.
    private func editTask(_ id: String, _ work: @escaping (EditorSession) -> Void) {
        guard writeHost != nil, let box = boxViews.values.first(where: { $0.taskIds().contains(id) }) else { return }
        beginEditing(box, at: nil) { [weak box] in
            guard let box else { return }
            _ = box.taskCall { work($0) }
        }
    }

    // MARK: Select lines

    /// "Select lines" turned on or off: the bar shows (or goes) and leaving the mode drops the picks.
    @objc private func pickModeChanged() {
        if PickMode.on {
            pickBar.build(palette: palette)
            pickBar.onAction = { [weak self] in self?.pickAction($0) }
            if pickBar.superview == nil { addSubview(pickBar) }
            placePickBar()
            bringSubviewToFront(pickBar)
            notify?("Tap lines to select them")
        } else {
            pickBar.removeFromSuperview()
            if let any = boxViews.values.first(where: { $0.editor != nil }) { PagePicks.clearAll(any) }
        }
    }

    /// The bar at the foot of the part of the page the keyboard leaves visible.
    private func placePickBar() {
        guard pickBar.superview != nil else { return }
        pickBar.place(in: CGRect(x: contentOffset.x, y: contentOffset.y, width: bounds.width, height: max(bounds.height - contentInset.bottom, 100)))
    }

    /// A pick bar button: what the keys do while lines are picked.
    private func pickAction(_ name: String) {
        guard let any = boxViews.values.first(where: { $0.editor != nil }) else {
            PickMode.set(false)
            return
        }
        switch name {
        case "done":
            PickMode.set(false)
        case "copy":
            if let c = PagePicks.copy(any) { BoxTextView.put(c) }
        case "cut":
            if let c = PagePicks.cut(any) { BoxTextView.put(c) }
        default:
            _ = PagePicks.handle(name, in: any)
        }
    }

    // MARK: Comments

    /// The toolbar's Comment button: mark the selection with a new thread and ask for the comment in the panel.
    private func startComment() {
        guard let box = editing, writeHost != nil else { return }
        let quote = box.selectedQuote
        guard !quote.isEmpty else { return }
        CommentsModel.shared.begin(box: box, quote: quote)
        hideToolbar()
    }

    /// Full width was turned on or off: lay the boxes out again.
    @objc private func fullWidthChanged() { relayout() }

    /// Threads were loaded, resolved or focused: draw the marks again (resolved ones plain, the open one stronger).
    @objc private func commentsChanged() {
        for view in boxViews.values { view.rerender() }
    }

    /// Take a thread's mark off the page (a cancelled or deleted thread): in every box that carries it, opening
    /// the boxes that were never edited.
    @objc private func commentUnset(_ note: Notification) {
        guard let id = note.object as? String else { return }
        let json = "{\"threadId\":\"\(id)\"}"
        for (boxId, view) in boxViews where view.hasThread(id) {
            if view.editor != nil {
                view.command("unsetComment", json)
            } else if let host {
                BoxEditor.open(boxId: boxId, host: host) { [weak self, weak view] result in
                    guard let self, let view, self.boxViews[boxId] === view, case let .success(editor) = result else { return }
                    self.editors[boxId] = editor
                    view.attach(editor)
                    view.command("unsetComment", json)
                }
            }
        }
    }

    // MARK: Creating, moving and resizing boxes

    /// A tap on empty canvas: a box 360 wide, 12 pt above the tap, in front (the web's click-to-create).
    /// On a live page the box exists on the server at once and is opened in the editor, so it can be typed in.
    private func createBox(at p: CGPoint, then: ((BoxTextView) -> Void)? = nil) {
        let x = max(Double(p.x - Self.originX), 0)
        let y = max(Double(p.y - originYNow - 12), 0)
        let front = (boxes.map(\.z).max() ?? 0) + 1
        let id = geometry.createBox(x: x, y: y, width: 360, front: front)
        boxes = geometry.apply(to: pageBoxes)
        let view = makeBoxView(id)
        view.show(content: [])
        view.setWidth(360)
        relayout()
        if geometry.savesToServer {
            beginEditing(view, at: nil) { [weak view] in if let view { then?(view) } }
        } else {
            // No server (look states): the box is drawn as the web draws a new one, without an editor.
            editing = view
            view.chrome = true
            surface.bringSubviewToFront(view)
            EditorFocus.shared.set(nil)
        }
    }

    /// A tap in the blank band well right of a top-level picture (`ImageBeside`, docs/design/images.md phase A): a new box at
    /// the tap (not snapped to the picture's top), made as a tap on empty canvas makes one (`createBox`: in front,
    /// edited, gone again when left empty). Placed layout and an editable page only; not on a handle (`moveHit`: a selected
    /// image's resize handles, the move bar, the width handle). True when it made a box.
    private func besideImageTapped(_ p: CGPoint) -> Bool {
        guard !stacked, writeHost != nil, !InkTool.shared.inking, p.y >= originYNow, let box = box(at: p), moveHit(p) == nil,
              box.pictureBeside(box.convert(p, from: surface)) != nil else { return false }
        createBox(at: p)
        return true
    }

    /// The lasso's Paste Image on blank canvas: a box at the tap point, and the clipboard's picture uploaded into it.
    private func pasteImageFromInk(at p: CGPoint) {
        let providers = UIPasteboard.general.itemProviders.filter(PlatformMedia.wants)
        guard !providers.isEmpty, writeHost != nil else { return }
        // Page point to the surface; the box's top is 12 pt above where it is made.
        let at = CGPoint(x: p.x + ink.origin.x, y: p.y + ink.origin.y + 12)
        createBox(at: at) { view in
            PlatformMedia.load(providers) { MediaHub.shared.upload($0, into: view) }
        }
    }

    /// Phones' "Add a text box": a new box 24 px under the lowest one (the web's `boxBelow`; heights as drawn here), opened
    /// in the editor. Stacked, it shows last.
    private func addBoxBelow(then: ((BoxTextView) -> Void)? = nil) {
        let bottom = boxes.reduce(0.0) { m, b in max(m, b.y + Double(boxViews[b.id]?.contentHeight ?? 40)) }
        let y = boxes.isEmpty ? 0 : bottom + 24
        createBox(at: CGPoint(x: Self.originX, y: originYNow + 12 + CGFloat(y)), then: then)
    }

    /// The ribbon's Image and File attachment with no box being edited can still put what was picked on the page: in a new
    /// box under the others (`EditorFocus.addBox`).
    private func publishAddBox() {
        EditorFocus.shared.offerAddBox(self, can: writeHost != nil) { [weak self] then in
            guard let self, self.writeHost != nil else { return }
            self.addBoxBelow { then($0) }
        }
    }

    private func addBoxText() -> NSAttributedString {
        let s = NSMutableAttributedString()
        if let plus = UIImage.lucide("plus", size: 15, color: palette.textMuted) {
            let a = NSTextAttachment(image: plus)
            a.bounds = CGRect(x: 0, y: -2.5, width: 15, height: 15)
            s.append(NSAttributedString(attachment: a))
        }
        s.append(NSAttributedString(string: "  Add a text box", attributes: [.font: WebType.ui(13), .foregroundColor: palette.textMuted]))
        return s
    }

    /// The server refused a box change (the store has taken it back): say so and draw the page as it is.
    private func boxFailed(_ id: String, _ message: String?) {
        if let message { notify?(message) }
        if let view = boxViews[id], !geometry.apply(to: pageBoxes).contains(where: { $0.id == id }) {
            if view === editing { stopEditing(drop: false) }
            view.removeFromSuperview()
            boxViews[id] = nil
            editors[id] = nil
        }
        if let lastPage {
            show(lastPage, host: host)
        } else {
            boxes = geometry.apply(to: pageBoxes)
            relayout()
        }
    }

    /// A box left empty goes away (the web removes an empty box on leaving it): at once on screen, on
    /// the server by `deleteBox`, which refuses a box that has anything in it.
    private func removeIfEmpty(_ box: BoxTextView) {
        guard !stacked, box.boxId != "default", box.shownText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        if geometry.savesToServer {
            if box.editor == nil && !geometry.isLocal(box.boxId) { return } // never opened: not ours to remove
        } else if !geometry.isLocal(box.boxId) {
            return
        }
        geometry.deleteBox(box.boxId)
        boxes.removeAll { $0.id == box.boxId }
        boxViews[box.boxId] = nil
        editors[box.boxId] = nil
        box.removeFromSuperview()
    }

    /// The box is being edited or dragged: in front of the others (the web does on focus and on drag start).
    private func bringToFront(_ id: String) {
        guard !stacked, let mine = boxes.first(where: { $0.id == id }) else { return }
        let others = boxes.filter { $0.id != id }.map(\.z).max() ?? -1
        guard mine.z <= others else { return }
        geometry.bringToFront(id, z: others + 1)
        boxes = geometry.apply(to: pageBoxes)
        relayout()
    }

    private func moveHit(_ p: CGPoint) -> Drag? {
        guard let box = editing, box.superview != nil, let b = boxes.first(where: { $0.id == box.boxId }) else { return nil }
        let f = box.frame
        // A selected image's resize handles come first (they sit inside the box, on phones too).
        if let h = box.imageHandle(at: box.convert(p, from: surface)) {
            return .image(id: b.id, handle: h.handle, start: p, w: h.rect.width, aspect: h.aspect, maxW: h.maxWidth)
        }
        // A table's column edge (inside the box).
        if let e = box.tableEdge(at: box.convert(p, from: surface)) { return .column(id: b.id, col: e.col, start: p, w: e.width) }
        guard !stacked else { return nil }
        // The top bar (12 high in the web, a bigger target here) and the width handle on the right edge.
        if CGRect(x: f.minX, y: f.minY - 26, width: f.width, height: 34).contains(p) {
            return .move(id: b.id, start: p, x: b.x, y: Double(drawnY[b.id] ?? CGFloat(b.y))) // from where it is drawn
        }
        // The width handle: the whole right edge (28 wide), and the bottom-right corner (32 × 32).
        if CGRect(x: f.maxX - 16, y: f.maxY - 16, width: 32, height: 32).contains(p) || CGRect(x: f.maxX - 14, y: f.minY, width: 28, height: f.height).contains(p) {
            return .resize(id: b.id, start: p, w: Double(f.width))
        }
        return nil
    }

    @objc private func panned(_ pan: UIPanGestureRecognizer) {
        let p = pan.location(in: surface)
        switch pan.state {
        case .began:
            drag = moveHit(pan.location(in: surface))
            if let drag {
                hideToolbar()
                switch drag {
                case let .move(id, _, _, _), let .resize(id, _, _): bringToFront(id)
                case let .image(_, _, _, w, _, _): imageSent = (.distantPast, w); imageWanted = w
                case .column: break
                }
            }
        case .changed:
            guard let drag else { return }
            if case let .image(id, handle, start, w, aspect, maxW) = drag {
                let dx = p.x - start.x
                imageWanted = min(max(w + (handle.growsLeft ? -dx : dx), 80), maxW).rounded()
                if abs(imageWanted - imageSent.width) >= 2, Date().timeIntervalSince(imageSent.at) > 0.08 {
                    let more = imageSent.at != .distantPast
                    imageSent = (Date(), imageWanted)
                    boxViews[id]?.resizeImage(width: imageWanted, aspect: aspect, more: more)
                }
                return
            }
            if case let .column(id, col, start, w) = drag {
                boxViews[id]?.previewColumn(col, width: max(w + (p.x - start.x), TableColumns.minWidth))
                return
            }
            switch drag {
            case .image, .column: break
            case let .move(id, start, x, y):
                geometry.moveBox(id, x: max(x + Double(p.x - start.x), 0), y: RuleSnap.y(max(y + Double(p.y - start.y), 0), rules: settings?.rules))
            case let .resize(id, start, w):
                geometry.resizeBox(id, width: min(max(w + Double(p.x - start.x), 120), 2400))
            }
            boxes = geometry.apply(to: pageBoxes)
            relayout()
            if Date().timeIntervalSince(lastCommit) > 0.15 {
                lastCommit = Date()
                switch drag {
                case let .move(id, _, _, _), let .resize(id, _, _): geometry.commit(id)
                case .image, .column: break
                }
            }
        case .ended, .cancelled, .failed:
            guard let finished = drag else { return }
            drag = nil
            switch finished {
            case let .move(id, _, _, _), let .resize(id, _, _): geometry.commit(id)
            case let .image(id, _, _, _, aspect, _):
                if imageWanted != imageSent.width { boxViews[id]?.resizeImage(width: imageWanted, aspect: aspect, more: imageSent.at != .distantPast) }
            case let .column(id, col, start, w):
                if pan.state == .ended { boxViews[id]?.commitColumn(col, width: max(w + (p.x - start.x), TableColumns.minWidth), from: w) } else { boxViews[id]?.previewColumn(col, width: nil) }
            }
            updateToolbar()
        default: break
        }
    }

    // MARK: Floating toolbar

    private func hideToolbar() { toolbar.hide() }

    // MARK: Block handle

    /// The ⋮⋮ handle left of the block the caret is in, while a box is edited: drag it to move the block within the box
    /// (`EditorSession.moveBlock`), a line shows where it lands.
    private func updateBlockHandle() {
        guard let box = editing, drag == nil, writeHost?.savesBoxes ?? false, !stacked, blockFrom == nil, let rect = box.caretLineRect else {
            if blockFrom == nil { blockHandle.isHidden = true }
            return
        }
        if blockHandle.superview == nil {
            blockHandle.contentMode = .center
            blockHandle.isUserInteractionEnabled = true
            blockHandle.accessibilityLabel = "Move block"
            let pan = UIPanGestureRecognizer(target: self, action: #selector(blockPanned(_:)))
            pan.maximumNumberOfTouches = 1
            blockHandle.addGestureRecognizer(pan)
            // iPad pointer: the grip lifts under the pointer (iPadOS has no open/closed-hand pointer; the lift is its "grab").
            blockHandle.addInteraction(UIPointerInteraction(delegate: GripPointer.shared))
            dropLine.isUserInteractionEnabled = false
            dropLine.isHidden = true
            surface.addSubview(blockHandle)
            surface.addSubview(dropLine)
        }
        blockHandle.image = UIImage(named: "lucide-grip-vertical")?.withRenderingMode(.alwaysTemplate)
        blockHandle.tintColor = UIColor(cgColor: palette.textMuted.cgColor)
        let c = surface.convert(CGPoint(x: -16, y: rect.midY), from: box)
        blockHandle.bounds = CGRect(x: 0, y: 0, width: 28, height: 36)
        blockHandle.center = c
        surface.bringSubviewToFront(blockHandle)
        blockHandle.isHidden = false
    }

    @objc private func blockPanned(_ pan: UIPanGestureRecognizer) {
        guard let box = editing else { return }
        let p = pan.location(in: surface)
        switch pan.state {
        case .began:
            blockFrom = box.caretOffset
            isScrollEnabled = false
            blockHandle.alpha = 0.6
        case .changed:
            guard let from = blockFrom else { return }
            // The box under the finger: a block can be dropped in another box too.
            let target = self.box(at: p) ?? box
            // In its own box (gutter included) the line drops by the shared rules: height picks the gap, x snaps the level.
            if target === box, !PagePicks.active(box), let t = box.lineDropTarget(from: from, at: surface.convert(p, to: box)) {
                showLineDrop(box, t)
                return
            }
            hideLineDropExtras()
            let t = blockTarget(target, surface.convert(p, to: target))
            dropLine.backgroundColor = UIColor(cgColor: palette.accent.cgColor)
            let y = surface.convert(CGPoint(x: 0, y: t.after ? t.rect.maxY : t.rect.minY), from: target).y
            dropLine.frame = CGRect(x: target.frame.minX, y: y - 1, width: target.frame.width, height: 2)
            dropLine.isHidden = false
            surface.bringSubviewToFront(dropLine)
        case .ended:
            if let from = blockFrom {
                let target = self.box(at: p) ?? box
                if target === box, !PagePicks.active(box), let lt = box.lineDropTarget(from: from, at: surface.convert(p, to: box)) {
                    if box.lineDrop(lt) {
                        PageHistory.shared.refresh()
                        notify?("Block moved")
                    }
                } else {
                    let t = blockTarget(target, surface.convert(p, to: target))
                    dropBlock(from: box, at: from, onto: target, t.offset, t.after)
                }
            }
            endBlockDrag()
        default:
            endBlockDrag()
        }
    }

    /// The accent line (2 pt) where the dragged block would land (the look state `block-drop` shows it without a finger).
    private func lookDropLine(_ target: BoxTextView, _ t: (offset: Int, rect: CGRect, after: Bool)) {
        if dropLine.superview == nil { dropLine.isUserInteractionEnabled = false; surface.addSubview(dropLine) }
        dropLine.backgroundColor = UIColor(cgColor: palette.accent.cgColor)
        let y = surface.convert(CGPoint(x: 0, y: t.after ? t.rect.maxY : t.rect.minY), from: target).y
        dropLine.frame = CGRect(x: target.frame.minX, y: y - 1, width: target.frame.width, height: 2)
        dropLine.isHidden = false
        surface.bringSubviewToFront(dropLine)
    }

    /// The line drag's indicator (the web's .line-drop-indicator): a 2 pt accent line from where the line's text will start to the
    /// box's right edge, a ring at its start, and the hint ("Subtask of …", "Under …") above its right end.
    private func showLineDrop(_ box: BoxTextView, _ t: LineDropTarget) {
        if dropRing.superview == nil {
            dropRing.isUserInteractionEnabled = false
            dropHint.isUserInteractionEnabled = false
            surface.addSubview(dropRing)
            surface.addSubview(dropHint)
        }
        let start = surface.convert(CGPoint(x: t.x, y: t.y), from: box)
        let accent = UIColor(cgColor: palette.accent.cgColor)
        dropLine.backgroundColor = accent
        dropLine.layer.cornerRadius = 1
        dropLine.frame = CGRect(x: start.x, y: start.y - 1, width: max(24, box.frame.maxX - start.x), height: 2)
        dropLine.isHidden = false
        surface.bringSubviewToFront(dropLine)
        dropRing.layer.cornerRadius = 4
        dropRing.layer.borderWidth = 2
        dropRing.layer.borderColor = palette.accent.cgColor
        dropRing.backgroundColor = UIColor(cgColor: palette.bgElevated.cgColor)
        dropRing.frame = CGRect(x: start.x - 4, y: start.y - 4, width: 8, height: 8)
        dropRing.isHidden = false
        surface.bringSubviewToFront(dropRing)
        guard let hint = t.hint else {
            dropHint.isHidden = true
            return
        }
        dropHint.text = hint
        dropHint.font = .systemFont(ofSize: 12)
        dropHint.textColor = .white
        dropHint.textAlignment = .center
        dropHint.lineBreakMode = .byTruncatingTail
        dropHint.backgroundColor = accent
        dropHint.layer.cornerRadius = 9
        dropHint.clipsToBounds = true
        let w = min(dropHint.intrinsicContentSize.width + 14, max(60, dropLine.frame.width))
        dropHint.frame = CGRect(x: dropLine.frame.maxX - w, y: start.y - 1 - 5 - 18, width: w, height: 18)
        dropHint.isHidden = false
        surface.bringSubviewToFront(dropHint)
    }

    private func hideLineDropExtras() {
        dropRing.isHidden = true
        dropHint.isHidden = true
    }

    private func endBlockDrag() {
        blockFrom = nil
        isScrollEnabled = true
        blockHandle.alpha = 1
        dropLine.isHidden = true
        hideLineDropExtras()
        updateBlockHandle()
    }

    /// Drop the block the handle holds (or the picked lines, while any are picked) before or after the block at `to` of `target`.
    /// In the same box that is one move; into another box it is a take here (from every box that has picks) and an insert there,
    /// linked into one page-undo step, and a refused insert undoes the takes.
    private func dropBlock(from source: BoxTextView, at from: Int, onto target: BoxTextView, _ to: Int, _ after: Bool) {
        let picked = PagePicks.active(source)
        let fromOthers = picked && PagePicks.picked(source, besides: target)
        if !fromOthers && (target === source || picked && target.pickSession.map({ $0.pickCount() > 0 }) == true) {
            // Everything picked is in the target box (or the block is the handle's, in the same box): one move there.
            var moved = false
            if picked {
                moved = target.pickRun(edits: true) { s in s.pickMoveTo(to: UInt32(to), after: after) }
            } else {
                moved = source.moveBlock(from: from, to: to, after: after)
            }
            if moved {
                PageHistory.shared.refresh()
                notify?("Block moved")
            }
            return
        }
        var taken: [PickBox] = []
        let slice: BlockSlice
        if picked {
            guard let t = PagePicks.takeAll(source, except: target) else { return }
            taken = t.boxes
            slice = t.slice
        } else {
            guard let one = source.takeBlock(at: from) else { return }
            taken = [source]
            slice = one
        }
        openForEdit(target) { [weak self, taken] opened in
            if let opened, opened.insertBlock(slice, at: to, after: after) {
                PagePicks.linkMove(self?.host, from: taken, into: opened)
                self?.notify?("Block moved")
            } else {
                for b in taken.reversed() { b.undoEdit() }
                self?.notify?("Couldn’t move the block")
            }
            PageHistory.shared.refresh()
        }
    }

    /// A box with its engine session (opened now when it hasn't been edited yet); nil when it can't be opened.
    private func openForEdit(_ box: BoxTextView, _ done: @escaping (BoxTextView?) -> Void) {
        if box.editor != nil {
            done(box)
            return
        }
        guard let host = writeHost else {
            done(nil)
            return
        }
        let id = box.boxId
        BoxEditor.open(boxId: id, host: host) { [weak self, weak box] result in
            guard let self, let box, self.boxViews[id] === box, case let .success(editor) = result else {
                done(nil)
                return
            }
            self.editors[id] = editor
            box.attach(editor)
            done(box)
        }
    }

    /// Where a block dropped at `p` (box coordinates) lands: the line there, before or after it.
    private func blockTarget(_ box: BoxTextView, _ p: CGPoint) -> (offset: Int, rect: CGRect, after: Bool) {
        let y = min(max(p.y, 1), max(box.bounds.height - 1, 1))
        let offset = box.offset(at: CGPoint(x: max(p.x, 4), y: y))
        let rect = box.lineRect(at: offset)
        return (offset, rect, y > rect.midY)
    }

    // MARK: Link bubble

    /// The bubble a tapped link shows (UIKit's edit menu, the system look), anchored above the link.
    private lazy var linkBubble = UIEditMenuInteraction(delegate: self)
    private var bubbleLink: (box: BoxTextView, target: LinkTarget, point: CGPoint)?

    private func showLinkBubble(_ box: BoxTextView, _ target: LinkTarget, at point: CGPoint, rect: CGRect) {
        if linkEditor.isShown { hideLinkEditor(refocus: false) }
        bubbleLink = (box, target, point)
        let r = convert(rect, from: box)
        let config = UIEditMenuConfiguration(identifier: "link", sourcePoint: CGPoint(x: r.midX, y: r.minY))
        config.preferredArrowDirection = .down
        linkBubble.presentEditMenu(with: config)
    }

    /// Open, Copy link and (where the page can be edited, for an address) Edit link: the Make Link editor on the whole link.
    fileprivate func linkActions(_ box: BoxTextView, _ target: LinkTarget, at point: CGPoint) -> [UIAction] {
        var items = [
            UIAction(title: L10n.linkOpen, image: UIImage(systemName: "arrow.up.right.square")) { _ in PageLinkActions.follow(target) },
            UIAction(title: L10n.linkCopy, image: UIImage(systemName: "link")) { [weak self] _ in
                UIPasteboard.general.string = PageLinkActions.copyText(target)
                self?.notify?("Link copied")
            },
        ]
        if case .url = target, writeHost != nil, onTaskToggle != nil {
            items.append(UIAction(title: L10n.linkEdit, image: UIImage(systemName: "pencil")) { [weak self, weak box] _ in
                guard let self, let box else { return }
                self.beginEditing(box, at: point) { [weak self] in self?.showLinkEditor() }
            })
        }
        return items
    }

    // MARK: Link editor

    /// Show the link editor under the selection or caret of the box being edited (the toolbar and
    /// ribbon Link buttons, Cmd+K): prefilled when the selection is in a link.
    private func showLinkEditor() {
        guard let box = editing, box.editor != nil, let ctx = box.prepareLink() else { return }
        hideToolbar()
        menu.isHidden = true
        if linkEditor.superview == nil { addSubview(linkEditor) }
        linkEditor.present(palette: palette, text: ctx.text, address: ctx.href, maxWidth: max(min(bounds.width - 16, 360), 200), phone: stacked)
        let anchor = convert(ctx.rect, from: box)
        let visible = CGRect(x: contentOffset.x, y: contentOffset.y, width: bounds.width, height: max(bounds.height - contentInset.bottom, 100))
        let size = linkEditor.size
        // Inside the canvas with the toolbar's 8 pt margin, measured from the safe edge so the shadow doesn't touch the window.
        let right = visible.maxX - max(adjustedContentInset.right, safeAreaInsets.right) - 8
        let x = min(max(anchor.minX, visible.minX + 8), max(right - size.width, visible.minX + 8))
        var y = anchor.maxY + 8
        if y + size.height > visible.maxY - 8 { y = max(anchor.minY - 8 - size.height, visible.minY + 8) }
        linkEditor.frame = CGRect(origin: CGPoint(x: x, y: y), size: size)
        bringSubviewToFront(linkEditor)
        if LookData.state == nil { linkEditor.focusFirst() } // look shots: no keyboard in the picture
    }

    private func hideLinkEditor(refocus: Bool) {
        guard linkEditor.isShown else { return }
        linkEditor.dismiss()
        if refocus, let box = editing { _ = box.becomeFirstResponder() }
        updateToolbar()
    }

    private func applyLink(text: String, address: String) {
        guard let box = editing else { return }
        linkEditor.dismiss()
        _ = box.becomeFirstResponder()
        EditorFocus.shared.run("editLink", ["text": text, "href": address])
        updateToolbar()
    }

    private func removeLink() {
        guard let box = editing else { return }
        linkEditor.dismiss()
        _ = box.becomeFirstResponder()
        EditorFocus.shared.run("unsetLink")
        updateToolbar()
    }

    /// Show the toolbar over the selected text of the box being edited, or hide it.
    private func updateToolbar() {
        updateBlockHandle()
        guard let box = editing, drag == nil, !linkEditor.isShown, menu.superview == nil || menu.isHidden, let rect = box.selectionBounds else {
            hideToolbar()
            return
        }
        if toolbar.superview == nil { addSubview(toolbar) }
        toolbar.build(palette: palette, maxWidth: stacked ? bounds.width - 16 : .greatestFiniteMagnitude, table: EditorFocus.shared.table != nil, code: EditorFocus.shared.codeLanguage != nil, taskMenu: stacked)
        toolbar.refreshStates()
        let visible = CGRect(x: contentOffset.x, y: contentOffset.y, width: bounds.width, height: max(bounds.height - contentInset.bottom, 100))
        toolbar.isHidden = false
        toolbar.place(over: convert(rect, from: box), visible: visible)
        bringSubviewToFront(toolbar)
    }

    /// The front-most box under a point of the surface.
    private func box(at p: CGPoint) -> BoxTextView? {
        surface.subviews.reversed().compactMap { $0 as? BoxTextView }.first { $0.frame.contains(p) }
    }

    /// Focus `box` with the caret at `point` (box coordinates; nil: at the end). Opens the box in
    /// the engine the first time.
    private func beginEditing(_ box: BoxTextView, at point: CGPoint?, restoreSelection: Bool = false, then: (() -> Void)? = nil) {
        if box === editing {
            if let point { box.placeCaret(at: point) }
            then?()
            return
        }
        stopEditing()
        if selected != nil { selected = nil; applySelection() }
        let focus = { [weak self, weak box] in
            guard let self, let box, box.superview != nil else { return }
            self.editing = box
            box.chrome = true
            self.surface.bringSubviewToFront(box)
            if !restoreSelection { self.bringToFront(box.boxId) }
            _ = box.becomeFirstResponder()
            if !restoreSelection { if let point { box.placeCaret(at: point) } else { box.placeCaretAtEnd() } }
            if let point { box.beginTitleEdit(at: point) }
            EditorFocus.shared.set(box)
            then?()
        }
        if box.editor != nil {
            focus()
            return
        }
        guard let host = writeHost, opening == nil else { return }
        let id = box.boxId
        opening = id
        BoxEditor.open(boxId: id, host: host) { [weak self, weak box] result in
            guard let self else { return }
            self.opening = nil
            guard let box, self.boxViews[id] === box, case let .success(editor) = result else { return }
            self.editors[id] = editor
            box.attach(editor)
            focus()
        }
    }

    /// Run `work` with `box` open in the engine, without editing it (no caret, no keyboard; the box being edited stays so): a
    /// checklist tick on any box. Opens the box in the engine the first time.
    private func withEngine(_ box: BoxTextView, _ work: @escaping (BoxTextView) -> Void) {
        if box.editor != nil {
            work(box)
            return
        }
        guard let host else { return }
        let id = box.boxId
        BoxEditor.open(boxId: id, host: host) { [weak self, weak box] result in
            guard let self, let box, self.boxViews[id] === box else { return }
            // Opened meanwhile (a second quick tap): the work goes to that engine.
            if box.editor == nil {
                guard case let .success(editor) = result else { return }
                self.editors[id] = editor
                box.attach(editor)
            }
            work(box)
        }
    }

    private func stopEditing(drop: Bool = true) {
        guard let box = editing else { return }
        host?.clearLocalCursor()
        editing = nil
        blockHandle.isHidden = true
        hideToolbar()
        if linkEditor.isShown { linkEditor.dismiss() }
        if drop { removeIfEmpty(box) }
        box.endTitleEdit()
        box.chrome = false
        _ = box.resignFirstResponder()
        EditorFocus.shared.set(nil)
        relayout()
    }

    /// Other people's carets (polled by the live page): each box draws its own.
    private var remoteCursorList: [BoxCursor] = []

    private func setRemoteCursors(_ list: [BoxCursor]) {
        remoteCursorList = list
        CanvasNav.shared.publish(list)
        for (id, view) in boxViews { view.remoteCursors = list.filter { $0.boxId == id } }
    }

    /// Someone else changed the page: every open box merges the page document again (the
    /// read-only boxes redraw from the snapshot in `show`).
    private func remoteChanged() {
        ink.reload()
        // The open boxes' sessions are on the live page: they take others' changes at their next call.
        for id in editors.keys { boxViews[id]?.remoteChanged() }
    }

    /// After a reconnect that made a new live page, the boxes being edited open again on it (their sessions belong to the
    /// old page); what was typed is on the new page from the store.
    private func reopenStaleEditors() {
        guard let host, let token = host.pageToken else { return }
        for (id, editor) in editors where editor.pageToken != nil && editor.pageToken != token {
            BoxEditor.open(boxId: id, host: host) { [weak self] result in
                guard let self, let view = self.boxViews[id], self.editors[id] === editor, case let .success(fresh) = result else { return }
                self.editors[id] = fresh
                view.attach(fresh)
                if view === self.editing { EditorFocus.shared.set(view) }
            }
        }
    }

    /// The page's undo or redo is about to run (`PageHistory`): stop a pen stroke, note each open box's revision; the
    /// returned closure runs once core has taken the step.
    private func beginHistoryStep() -> (() -> Void)? {
        if ink.session.busy { ink.session.cancel() }
        let before = editors.mapValues { $0.session.revision() }
        return { [weak self] in self?.historyStepped(before) }
    }

    /// Core took an undo or redo step: draw what it changed again (strokes, boxes' text, geometry) and, when it was a box's
    /// text, put the caret back in that box (the session restored its selection), as the web does.
    private func historyStepped(_ before: [String: UInt64]) {
        ink.reload()
        geometry.pageUndone()
        var touched: BoxTextView?
        for (id, editor) in editors {
            guard let view = boxViews[id] else { continue }
            if editor.session.revision() != before[id], touched == nil || view === editing { touched = view }
            view.remoteChanged()
        }
        if let view = touched, view !== editing, !InkTool.shared.inking {
            // That box takes the keyboard with the caret where the session put it (where the change was), kept in view.
            beginEditing(view, at: nil, restoreSelection: true) { [weak self, weak view] in
                if let self, let view { self.keepCaretVisible(view) }
            }
        }
    }

    /// The `/`, `[[` or `@` popover of the box being edited (nil content: close it).
    private func showMenu(_ box: BoxTextView, _ content: MenuContent?) {
        if content != nil { hideToolbar() }
        guard let content else {
            if menuOwner === box || menuOwner == nil { menu.isHidden = true }
            return
        }
        menuOwner = box
        if menu.superview == nil {
            menu.isHidden = true
            addSubview(menu)
        }
        menu.onPick = { [weak box] i in box?.pickMenuRow(i) }
        menu.show(content, palette: palette)
        let visible = CGRect(x: contentOffset.x, y: contentOffset.y, width: bounds.width, height: max(bounds.height - contentInset.bottom, 100))
        menu.place(anchor: convert(content.anchor, from: box), visible: visible)
        menu.isHidden = false
        bringSubviewToFront(menu)
    }


    // MARK: Going to a heading, following someone

    /// The outline's accented heading follows the scroll (`CanvasNav.scrolled`; 96 pt is the page area's top under the chrome).
    override var contentOffset: CGPoint {
        didSet { if contentOffset.y != oldValue.y { outlineScrolled() } }
    }

    private func outlineScrolled() {
        guard window != nil else { return }
        CanvasNav.shared.scrolled(top: contentOffset.y + 96) { [weak self] id, offset in
            guard let self, let view = self.boxViews[id] else { return nil }
            let local = offset.map { view.caretRect(for: BoxTextPosition(Int($0))) } ?? view.bounds
            return self.convert(local, from: view).minY
        }
    }

    @objc private func revealRequested(_ note: Notification) {
        guard let id = note.userInfo?["box"] as? String else { return }
        reveal(boxId: id, offset: (note.userInfo?["offset"] as? UInt32).map { Int($0) }, caret: note.userInfo?["caret"] as? Bool ?? false,
               onlyIfHidden: note.userInfo?["onlyIfHidden"] as? Bool ?? false)
    }

    /// Going to a task's line from the Tasks view (`TaskFlash`): when this page has drawn the line, put it in the middle of the view.
    @objc private func taskRevealRequested(_ note: Notification) {
        guard let request = note.object as? TaskFlash.Request, window != nil else { return }
        for view in boxViews.values {
            guard let local = view.taskRowRect(request.taskId) else { continue }
            let r = convert(local, from: view)
            request.rect = r
            let height = max(bounds.height - contentInset.bottom, 100)
            let top = -contentInset.top
            let bottom = max(top, contentSize.height - bounds.height + contentInset.bottom)
            setContentOffset(CGPoint(x: contentOffset.x, y: min(max(r.midY - height / 2, top), bottom)), animated: false)
            return
        }
    }

    /// Scroll to a box, or to the line at `offset` in it (view offset). `caret`: edit there. `onlyIfHidden`: leave it when it is in view.
    func reveal(boxId: String, offset: Int?, caret: Bool, onlyIfHidden: Bool) {
        guard let view = boxViews[boxId] else { return }
        var local = view.bounds
        if let offset { local = view.caretRect(for: BoxTextPosition(offset)).insetBy(dx: -4, dy: -10) }
        let r = convert(local, from: view)
        let visible = CGRect(x: contentOffset.x, y: contentOffset.y, width: bounds.width, height: max(bounds.height - contentInset.bottom, 100))
        if !(onlyIfHidden && visible.insetBy(dx: 0, dy: 60).contains(r)) {
            let wanted = onlyIfHidden ? r.midY - visible.height / 2 : r.minY - 80
            let top = -contentInset.top
            let bottom = max(top, contentSize.height - bounds.height + contentInset.bottom)
            setContentOffset(CGPoint(x: contentOffset.x, y: min(max(wanted, top), bottom)), animated: true)
        }
        if caret, writeHost != nil, let offset {
            beginEditing(view, at: nil) { [weak view] in view?.placeCaret(offset: offset) }
        }
    }

    private func keepCaretVisible(_ box: BoxTextView) {
        guard box === editing, box.isFirstResponder, let range = box.selectedTextRange else { return }
        let caret = box.caretRect(for: range.end)
        let r = convert(caret, from: box).insetBy(dx: -20, dy: -40)
        scrollRectToVisible(r, animated: false)
    }

    @objc private func keyboardChanged(_ note: Notification) {
        guard let window, let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let hiding = note.name == UIResponder.keyboardWillHideNotification
        let mine = convert(bounds, to: window)
        let overlap = hiding ? 0 : max(0, mine.maxY - end.minY)
        contentInset.bottom = overlap
        verticalScrollIndicatorInsets.bottom = overlap
        placePickBar()
        if let box = editing { keepCaretVisible(box) }
        // The keyboard was swiped away (`keyboardDismissMode = .interactive`): the box is no longer typed in, so it stops being
        // edited (as a tap on empty space would), and the next tap on it brings the caret and the keyboard back.
        // A tap on the ribbon can also take the keyboard (its F6 region is focusable): the box stays edited then, so the
        // ribbon's buttons still find it (`EditorFocus.box`) and act on its selection, as on the Mac (MacBoxView).
        if hiding {
            DispatchQueue.main.async { [weak self] in
                guard let self, let box = self.editing, !box.holdsKeyboard, !self.linkEditor.isShown else { return }
                if let v = UIResponder.nvCurrentFirst as? UIView, !(v is UIWindow), v !== self, !(v is UITextInput) { return }
                self.stopEditing()
            }
        }
    }

    // MARK: Ink and undo

    /// A pen tool was chosen: no box is being edited then, and the page takes the keyboard's undo and shake to undo
    /// (`PageUndoManager`, Cmd-Z below), which reach the ink through `EditorFocus`; not the three-finger gestures
    /// (`editingInteractionConfiguration`).
    /// Zoom belongs to ink mode: with a pen tool chosen two fingers pinch the page (and a double tap zooms); typing keeps plain scroll and
    /// text selection, and leaving ink puts the page back at 100%.
    ///
    /// Bugfix 1 only set `pinchGestureRecognizer.isEnabled = false`, once, at init. UIScrollView owns that recognizer and turns it
    /// back on itself whenever it re-evaluates zooming (e.g. `zoomScale = 1` when a page is shown, a new zoom range), so pinch kept
    /// zooming while typing. The range is the lock now: 1…1 while typing (UIKit does not zoom when min == max), set here on every
    /// mode change and after every page change.
    private func syncZoomMode() {
        let inking = InkTool.shared.inking
        let range = ZoomPolicy.range(inking: inking)
        let scale = ZoomPolicy.scale(zoomScale, inking: inking)
        // Back to 100% first (not animated: the range is locked right after), then the range.
        if abs(zoomScale - scale) > 0.001 { setZoomScale(scale, animated: false) }
        minimumZoomScale = range.lowerBound
        maximumZoomScale = range.upperBound
        bouncesZoom = inking
        pinchGestureRecognizer?.isEnabled = inking
    }

    @objc private func inkToolChanged() {
        let drawing = InkTool.shared.barOpen
        if drawing != shownDrawing {
            shownDrawing = drawing
            // Drawing mode keeps the page clean: the empty boxes' "Type '/' for commands…" goes and comes back with typing.
            for view in boxViews.values { view.setNeedsDisplay() }
            // Drawing mode puts the keyboard away.
            if drawing {
                if editing != nil { stopEditing() }
                _ = titleField.resignFirstResponder()
            }
        }
        if !InkTool.shared.inking, abs(zoomScale - 1) > 0.001 { snapBack() } else { syncZoomMode() }
        guard InkTool.shared.inking else { return }
        if editing != nil { stopEditing() }
        _ = becomeFirstResponder()
    }

    /// Drawing mode as the box views were last drawn for.
    private var shownDrawing = false

    /// Leaving ink snaps back on its own: an animated return to 100% with the page left-aligned again, the part that was in the
    /// middle of the screen staying about there. Pinch is off at once; the 1…1 range lock (`syncZoomMode`) follows when the
    /// animation ends, also if it is cut short, so UIKit's pinch can't come back on while typing.
    private func snapBack() {
        pinchGestureRecognizer?.isEnabled = false
        bouncesZoom = false
        let midY = (contentOffset.y + bounds.height / 2) / zoomScale
        UIView.animate(withDuration: 0.3, delay: 0, options: [.curveEaseInOut, .beginFromCurrentState, .allowUserInteraction]) {
            self.zoomScale = 1
            let inset = self.adjustedContentInset
            let height = self.surface.bounds.height
            let maxY = max(-inset.top, height - self.bounds.height + inset.bottom)
            self.contentOffset = CGPoint(x: -inset.left, y: min(max(-inset.top, midY - self.bounds.height / 2), maxY))
        } completion: { _ in
            self.syncZoomMode()
            self.updateToolbar()
            self.reportContentBottom()
        }
    }

    override var canBecomeFirstResponder: Bool { true }

    private let pageUndoManager = PageUndoManager()
    override var undoManager: UndoManager? { pageUndoManager }

    /// With a pen tool chosen the system's three-finger editing gestures are off (double-tap or swipe left to undo, swipe
    /// right to redo, the copy and paste pinches), as drawing apps do. The hand resting on the glass while writing with the
    /// Pencil set them off: each one undid the newest stroke and `beginHistoryStep` cancelled the stroke being drawn, so
    /// strokes and whole letters "undid themselves". Undo stays on the ribbon, Cmd-Z and shake.
    override var editingInteractionConfiguration: UIEditingInteractionConfiguration {
        InkTool.shared.inking ? .none : super.editingInteractionConfiguration
    }

    /// Cmd-Z and Shift-Cmd-Z on a hardware keyboard while the page (not a box) has the keyboard. They come before the
    /// system's own Undo and Redo (as the task title field's do), which would otherwise take the chord first.
    private var notedCommands = false
    override var keyCommands: [UIKeyCommand]? {
        if !notedCommands { notedCommands = true; BddTrace.note("pageCommands") }
        let undo = UIKeyCommand(input: "z", modifierFlags: .command, action: #selector(undoKey))
        let redo = UIKeyCommand(input: "z", modifierFlags: [.command, .shift], action: #selector(redoKey))
        for c in [undo, redo] { c.wantsPriorityOverSystemBehavior = true }
        var all = [undo, redo,
                   UIKeyCommand(input: "d", modifierFlags: .command, action: #selector(duplicateSelected)),
                   UIKeyCommand(input: UIKeyCommand.inputDelete, modifierFlags: [], action: #selector(deleteSelectedKey))]
        // A box selected as a whole (the web's `onBoxKey`, as the Mac's `keyDown`): Backspace deletes it too, Return edits
        // it, Tab and Shift+Tab select the next or previous box, the arrows nudge it and Escape lets it go. Only while a
        // box is selected and none is edited: a box being typed in sits below the page in the responder chain, and these
        // must never take its keys.
        if selected != nil, editing == nil {
            var box = [UIKeyCommand(input: "\u{8}", modifierFlags: [], action: #selector(deleteSelectedKey)),
                       UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(editSelected)),
                       UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(dropSelected)),
                       UIKeyCommand(input: "\t", modifierFlags: [], action: #selector(selectNextBox)),
                       UIKeyCommand(input: "\t", modifierFlags: .shift, action: #selector(selectPreviousBox))]
            // Phones stack the boxes: nothing to nudge (the web's `!isMobile`).
            if !stacked {
                for input in [UIKeyCommand.inputLeftArrow, UIKeyCommand.inputRightArrow, UIKeyCommand.inputUpArrow, UIKeyCommand.inputDownArrow] {
                    box.append(UIKeyCommand(input: input, modifierFlags: [], action: #selector(nudgeSelected(_:))))
                    box.append(UIKeyCommand(input: input, modifierFlags: .shift, action: #selector(nudgeSelected(_:))))
                }
            }
            // Before the system's own use of Tab and the arrows (keyboard focus).
            for c in box { c.wantsPriorityOverSystemBehavior = true }
            all += box
        }
        return all
    }

    /// The boxes where they are drawn, for reading order (top to bottom, then left to right).
    private var boxSpots: [SelectedBoxKeys.Spot] {
        boxes.enumerated().map { i, b in
            // Phones draw the boxes one under the other in their own order.
            SelectedBoxKeys.Spot(id: b.id, x: stacked ? 0 : b.x, y: stacked ? Double(i) : Double(drawnY[b.id] ?? CGFloat(b.y)))
        }
    }

    /// Return on a selected box: edit it again, the caret at the end (the web's Enter).
    @objc private func editSelected() {
        guard editing == nil, let id = selected, let view = boxViews[id] else { return }
        guard writeHost != nil else { return }
        beginEditing(view, at: nil)
    }

    /// Escape lets the selected box go.
    @objc private func dropSelected() {
        if selected != nil, editing == nil { select(nil) }
    }

    @objc private func selectNextBox() { selectAdjacent(back: false) }
    @objc private func selectPreviousBox() { selectAdjacent(back: true) }

    private func selectAdjacent(back: Bool) {
        guard editing == nil, let id = selected, let next = SelectedBoxKeys.adjacent(to: id, in: boxSpots, back: back) else { return }
        select(next)
    }

    /// The arrows move the selected box 10 pt (Shift: 1 pt; on a ruled page up and down go a whole line), as the web's nudge.
    @objc private func nudgeSelected(_ command: UIKeyCommand) {
        guard writeHost != nil, !stacked, editing == nil, let id = selected, let b = boxes.first(where: { $0.id == id }) else { return }
        let arrow: SelectedBoxKeys.Arrow
        switch command.input {
        case UIKeyCommand.inputLeftArrow: arrow = .left
        case UIKeyCommand.inputRightArrow: arrow = .right
        case UIKeyCommand.inputUpArrow: arrow = .up
        case UIKeyCommand.inputDownArrow: arrow = .down
        default: return
        }
        let ruled = settings?.rules == "lines" || settings?.rules == "grid"
        let to = SelectedBoxKeys.nudged(x: b.x, y: b.y, arrow: arrow, fine: command.modifierFlags.contains(.shift), ruled: ruled, unit: RuleSnap.unit)
        geometry.moveBox(id, x: to.x, y: to.y)
        geometry.commit(id)
        boxes = geometry.apply(to: pageBoxes)
        relayout()
    }

    // MARK: Selected box

    /// The top bar above a box (the band the web's move bar sits in): a tap there selects the box, the one being edited too.
    private func barHit(_ p: CGPoint) -> String? {
        for view in surface.subviews.reversed().compactMap({ $0 as? BoxTextView }) {
            let f = view.frame
            if CGRect(x: f.minX, y: f.minY - 26, width: f.width, height: 28).contains(p) { return view.boxId }
        }
        return nil
    }

    private func applySelection() {
        for (id, view) in boxViews { view.selectedBox = id == selected }
    }

    fileprivate func select(_ id: String?) {
        if id != nil { stopEditing() }
        selected = id
        applySelection()
        if id != nil { hideToolbar(); _ = becomeFirstResponder() }
    }

    private var selectedIds: [String] { selected.map { [$0] } ?? [] }

    /// Whether this person may edit the page (the web's `canEdit`): false for a viewer, a View only notebook or a view-only page
    /// share; then nothing on the canvas changes the page (audit #2).
    var canEdit = true {
        didSet {
            guard canEdit != oldValue else { return }
            if !canEdit { stopEditing(); if selected != nil { select(nil) } }
            ink.drawingAllowed = !stacked && canEdit
            setNeedsLayout()
            publishAddBox()
        }
    }
    /// The host for anything that changes the page: nil when the page is read only.
    fileprivate var writeHost: PageEditHost? { canEdit ? host : nil }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        let has = selected != nil && editing == nil && host != nil
        let canWrite = has && writeHost != nil
        switch action {
        case #selector(copy(_:)): return has
        case #selector(cut(_:)), #selector(delete(_:)), #selector(duplicateSelected), #selector(deleteSelected), #selector(deleteSelectedKey): return canWrite
        case #selector(paste(_:)): return canWrite && BoxClipboard.canPaste
        case #selector(undo(_:)): return EditorFocus.shared.canUndo
        case #selector(redo(_:)): return EditorFocus.shared.canRedo
        default: return super.canPerformAction(action, withSender: sender)
        }
    }

    override func copy(_ sender: Any?) {
        guard let host, !selectedIds.isEmpty else { return }
        BoxActions.copy(selectedIds, host: host) { [weak self] problem in self?.notify?(problem ?? "Box copied") }
    }

    override func cut(_ sender: Any?) {
        guard let host = writeHost, !selectedIds.isEmpty else { return }
        BoxActions.cut(selectedIds, host: host) { [weak self] problem in
            if let problem { self?.notify?(problem) } else { self?.select(nil); self?.notify?("Box cut") }
        }
    }

    override func paste(_ sender: Any?) {
        guard let host = writeHost else { return }
        BoxActions.paste(host: host) { [weak self] ids, problem in
            if let problem { self?.notify?(problem); return }
            if let last = ids.last { self?.selected = last; self?.applySelection() }
        }
    }

    override func delete(_ sender: Any?) { deleteSelected() }

    @objc fileprivate func deleteSelected() { removeSelected(thenNext: false) }

    /// Delete or Backspace on a selected box: the web then selects the next box (else the previous one), so the keys go on.
    @objc private func deleteSelectedKey() { removeSelected(thenNext: true) }

    private func removeSelected(thenNext: Bool) {
        guard let host = writeHost, !selectedIds.isEmpty else { return }
        let spots = boxSpots
        let next = !thenNext ? nil : selected.flatMap { SelectedBoxKeys.adjacent(to: $0, in: spots, back: false) ?? SelectedBoxKeys.adjacent(to: $0, in: spots, back: true) }
        BoxActions.delete(selectedIds, host: host) { [weak self] problem, taskIds in
            guard let self else { return }
            if let problem { self.notify?(problem); return }
            self.select(nil)
            BoxActions.sayDeleted(taskIds, phone: self.stacked, fallback: self.notify)
            if let next, self.boxViews[next] != nil { self.select(next) }
        }
    }

    @objc fileprivate func duplicateSelected() {
        guard let host = writeHost, !selectedIds.isEmpty else { return }
        BoxActions.duplicate(selectedIds, host: host) { [weak self] ids, problem in
            if let problem { self?.notify?(problem); return }
            if let last = ids.last { self?.selected = last; self?.applySelection() }
        }
    }

    /// Cmd-Z or Shift-Cmd-Z that no key command took (the page has the keyboard: after a picture moved with no box edited,
    /// a tap on blank canvas): the page's one undo / redo all the same.
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if let key = presses.first?.key, key.charactersIgnoringModifiers.lowercased() == "z",
           key.modifierFlags.contains(.command), key.modifierFlags.isDisjoint(with: [.control, .alternate]) {
            let redo = key.modifierFlags.contains(.shift)
            BddTrace.note("pagePress:\(redo ? "redo" : "undo")")
            if redo { EditorFocus.shared.redo() } else { EditorFocus.shared.undo() }
            return
        }
        super.pressesBegan(presses, with: event)
    }

    /// The system's Edit > Undo and Redo (`undo:` / `redo:` down the responder chain): taken here, not by a SwiftUI host above
    /// the page with its own, empty, undo manager.
    @objc func undo(_ sender: Any?) {
        BddTrace.note("pageUndoAction")
        EditorFocus.shared.undo()
    }
    @objc func redo(_ sender: Any?) { EditorFocus.shared.redo() }

    @objc private func undoKey() {
        BddTrace.note("pageKey")
        EditorFocus.shared.undo()
    }
    @objc private func redoKey() { EditorFocus.shared.redo() }

    // MARK: Gestures

    /// Where a long press means the whole box (its menu: Copy, Cut, Duplicate, Paste, Delete): the top bar above the box and a thin
    /// band along its sides and foot. Inside it is the text's.
    private func boxMenuZone(_ f: CGRect, _ p: CGPoint) -> Bool {
        guard f.insetBy(dx: 0, dy: -26).contains(p) else { return false }
        return p.y < f.minY + 4 || p.x < f.minX + 8 || p.x > f.maxX - 8 || p.y > f.maxY - 4
    }

    /// The box (not the one being edited) whose text a long press at `p` (surface coordinates) selects in: not its bar or edges,
    /// nor a chip, tick, circle or link (those have their own taps and menus). Nil: the press isn't a text press.
    private func pressTarget(_ p: CGPoint) -> BoxTextView? {
        guard writeHost != nil, !InkTool.shared.inking, !PickMode.on, drag == nil else { return nil }
        if let page = MediaHub.shared.pageId, NoteTasks.shared.selectMode(on: page) { return nil }
        guard let box = box(at: p), box !== editing, !boxMenuZone(box.frame, p) else { return nil }
        let local = box.convert(p, from: surface)
        if box.taskChip(at: local) != nil || box.checkbox(at: local) != nil || box.taskCircle(at: local) != nil
            || box.linkTarget(at: local) != nil || box.mediaItem(at: local) != nil { return nil }
        return box
    }

    @objc private func textPressed(_ press: UILongPressGestureRecognizer) {
        guard press.state == .began else { return }
        selectWordInBox(at: press.location(in: surface))
    }

    /// Edit the box at `p` (surface coordinates) with the word there selected and the edit menu shown.
    private func selectWordInBox(at p: CGPoint) {
        guard let box = pressTarget(p) else { return }
        let local = box.convert(p, from: surface)
        let onTitle = box.titleHit(at: local) != nil
        beginEditing(box, at: local) { [weak box] in
            guard let box, !onTitle else { return }
            box.selectWord(at: local)
        }
    }

    override func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
        // Taps inside the box being edited are its text interaction's (caret, word selection).
        if g === boxPan { return moveHit(g.location(in: surface)) != nil }
        if g === panGestureRecognizer, moveHit(g.location(in: surface)) != nil { return false }
        if g === singleTap || g === doubleTap, titleField.isEditable, titleField.frame.contains(g.location(in: surface)) { return false }
        if g === singleTap || g === doubleTap, toolbar.covers(g.location(in: self)) { return false }
        if g === singleTap || g === doubleTap, linkEditor.covers(g.location(in: self)) { return false }
        if g === singleTap || g === doubleTap, menu.covers(g.location(in: self)) { return false }
        // A task chip in the edited box is the page's tap, not the text's: BoxTextView passes those touches through (its hitTest).
        if g === singleTap, let box = editing, box.taskChip(at: g.location(in: box)) != nil { return true }
        // So is a checklist item's box (BoxTextView's hitTest passes those touches through too): the tick.
        if g === singleTap, let box = editing, box.checkbox(at: g.location(in: box)) != nil { return true }
        // So is a link in it (BoxTextView's hitTest passes them through too): the link bubble.
        if g === singleTap, !InkTool.shared.inking, let box = editing, box.linkTarget(at: g.location(in: box)) != nil { return true }
        // So is the blank band well right of a picture in it (BoxTextView's hitTest passes it through too): a new box there.
        if g === singleTap, !InkTool.shared.inking, let box = editing, box.pictureBeside(g.location(in: box)) != nil { return true }
        if g === singleTap || g === doubleTap, let box = editing, box.bounds.contains(g.location(in: box)) { return false }
        // A double tap on an image opens it (the box's own recognizer); it doesn't zoom the page.
        if g === doubleTap, let hit = box(at: g.location(in: surface)), hit.mediaItem(at: g.location(in: hit))?.kind == .image { return false }
        return super.gestureRecognizerShouldBegin(g)
    }

    @objc private func toggleZoom(_ tap: UITapGestureRecognizer) {
        // Cmd and a double tap picks the word (a hardware keyboard), as Cmd-double-click on the web.
        if tap.modifierFlags.contains(.command), !stacked, let box = box(at: tap.location(in: surface)), box.editor != nil {
            let o = box.offset(at: tap.location(in: box))
            PagePicks.commit(box, at: o)
            PagePicks.addWord(box, at: o, in: box.pickText)
            return
        }
        // A double tap on the text of a box not being edited selects the word there, as it does once the box is edited.
        if !InkTool.shared.inking, pressTarget(tap.location(in: surface)) != nil {
            selectWordInBox(at: tap.location(in: surface))
            return
        }
        guard ZoomPolicy.allowsZoom(inking: InkTool.shared.inking) else { return }
        if zoomScale > 1.01 {
            setZoomScale(1, animated: true)
        } else {
            let p = tap.location(in: surface)
            zoom(to: CGRect(x: p.x - bounds.width / 4, y: p.y - bounds.height / 4, width: bounds.width / 2, height: bounds.height / 2), animated: true)
        }
    }

    // MARK: CI evidence

    /// `-demoEdit YES` (corpus mode, CI screenshots): focus the first box and type into it through
    /// the same UITextInput calls the keyboard makes (Return, a "- " list rule, typing, a marked-text composition).
    private func runDemoIfAsked() {
        guard !demoDone, UserDefaults.standard.bool(forKey: "demoEdit"), let first = boxes.first, let box = boxViews[first.id] else { return }
        demoDone = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self, weak box] in
            guard let self, let box else { return }
            self.beginEditing(box, at: nil) {
                box.insertText("\n")
                box.insertText("- ")
                box.insertText("Typed on iPad")
                box.insertText("\n")
                box.insertText("through UITextInput")
                box.insertText("\n")
                box.setMarkedText("にほんご", selectedRange: NSRange(location: 4, length: 0))
            }
        }
    }

    /// `-lookState cursors` (CI): Ana's caret and Ben's selection in two boxes, with their name flags.
    private func runLookCursors() {
        guard !lookDone, UserDefaults.standard.bool(forKey: "previewSignedIn"), boxViews.count > 1 else { return }
        lookDone = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self else { return }
            let ids = self.boxViews.filter { $0.value.shownText.count > 6 }.sorted { $0.key < $1.key }.map(\.key)
            self.setRemoteCursors(LookCursors.demo(boxIds: ids))
        }
    }

    /// Look states with a box being edited (`-lookState edit-caret`, CI): the caret at the end of "Box c", as the web reference.
    private func runLookIfAsked() {
        if LookData.state == "cursors" { runLookCursors(); return }
        guard !lookDone, UserDefaults.standard.bool(forKey: "previewSignedIn"),
              let state = LookData.state, ["edit-caret", "ribbon-page-active", "edit-selection", "slash-menu", "edit-new-box", "edit-link", "box-selected", "table-tools", "code-language", "picks", "block-drop"].contains(state) else { return }
        if state == "box-selected" {
            // A box selected as a whole (no caret): the accent outline, as after a click on its top bar.
            guard let view = boxViews.values.first(where: { $0.shownText.contains("Box c") }) else { return }
            lookDone = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
                self?.selected = view.boxId
                self?.applySelection()
            }
            return
        }
        if state == "edit-new-box" {
            guard !boxViews.isEmpty else { return }
            lookDone = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
                guard let self else { return }
                self.createBox(at: CGPoint(x: Self.originX + 300, y: originYNow + 80))
                if let id = self.boxes.last?.id {
                    self.geometry.moveBox(id, x: 420, y: 110)
                    self.geometry.commit(id)
                    self.boxes = self.geometry.apply(to: self.pageBoxes)
                    self.relayout()
                }
            }
            return
        }
        guard let box = boxViews.values.first(where: { $0.shownText.contains("Box c") }) else { return }
        lookDone = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self, weak box] in
            guard let self, let box else { return }
            self.beginEditing(box, at: nil) {
                if state == "slash-menu" {
                    box.insertText("\n")
                    box.insertText("/")
                }
                if state == "edit-link" {
                    // The last line ("Box c") made a link, then the editor opened on it (prefilled, with Open and Remove).
                    let shown = box.shownText as NSString
                    let nl = shown.range(of: "\n", options: .backwards).location
                    let start = nl == NSNotFound ? 0 : nl + 1
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                        box.lookSelect(from: start)
                        EditorFocus.shared.run("editLink", ["text": shown.substring(from: start), "href": "example.com/notes"])
                    }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { self.showLinkEditor() }
                }
                if state == "table-tools" {
                    // A 3 x 3 table after "Box c", the caret in its first cell: the ribbon's Table group (the phone: the table menu).
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                        EditorFocus.shared.run("insertTable", ["rows": 3, "cols": 3, "header": true])
                        if self.stacked { DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { EditorFocus.shared.onTableMenu?() } }
                    }
                }
                if state == "code-language" {
                    // "Box c" turned into a code block, the caret in it, the language menu open (the web's select).
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                        EditorFocus.shared.run("toggleCodeBlock")
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { EditorFocus.shared.onCodeMenu?() }
                    }
                }
                if state == "picks" {
                    // The first and the last line picked (as Cmd-click on each): the accent 28 % band of the web line picks.
                    let shown = box.shownText as NSString
                    let nl = shown.range(of: "\n", options: .backwards).location
                    let last = nl == NSNotFound ? 0 : nl + 1
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                        for o in [0, last] {
                            PagePicks.commit(box, at: o)
                            PagePicks.toggleLine(box, at: o)
                        }
                    }
                }
                if state == "block-drop" {
                    // A block drag in progress: the drop line just under the first line.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
                        let first = box.lineRect(at: 0)
                        PagePicks.commit(box, at: 0)   // the dragged block (the first line), tinted as a pick: accent 28 %
                        PagePicks.toggleLine(box, at: 0)
                        self.lookDropLine(box, self.blockTarget(box, CGPoint(x: 20, y: first.maxY + 1)))
                    }
                }
                if state == "edit-selection" {
                    // The last line ("Box c"), as the web reference selects.
                    let shown = box.shownText as NSString
                    let nl = shown.range(of: "\n", options: .backwards).location
                    let start = nl == NSNotFound ? 0 : nl + 1
                    for t in [0.3, 1.0, 2.0] {
                        DispatchQueue.main.asyncAfter(deadline: .now() + t) {
                            box.lookSelect(from: start)
                            self.updateToolbar()
                        }
                    }
                }
            }
        }
    }
}

/// The long press that selects a word in a box not yet being edited. Fails at touch-down anywhere else (`accepts`), so it never
/// waits on or blocks the text's own gestures in the edited box, the page's pan, or a box's bar.
final class TextPressRecognizer: UILongPressGestureRecognizer {
    var accepts: ((UITouch) -> Bool)?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if let accepts, let touch = touches.first, !accepts(touch) {
            state = .failed
            return
        }
        super.touchesBegan(touches, with: event)
    }
}

/// The pan that moves or resizes the box being edited. Fails at touch-down when the touch is not on its bar or handle
/// (`accepts`), so it never competes with the page's own scrolling.
final class BoxDragRecognizer: UIPanGestureRecognizer {
    var accepts: ((UITouch) -> Bool)?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if let accepts, let touch = touches.first, !accepts(touch) {
            state = .failed
            return
        }
        super.touchesBegan(touches, with: event)
    }
}

/// The page surface: rule lines or grid, 28 points apart, as the web app draws them (LOOK.md 1.3):
/// a 1 pt line on the last point of every band, the pattern starting 7 pt below the surface origin.
final class PageSurfaceView: UIView {
    static let rule: CGFloat = 28
    var ruleColor = Palette.light.pageRule
    var separators: [CGFloat] = [] {
        didSet { if separators != oldValue { setNeedsDisplay() } }
    }
    var separatorColor = Palette.light.border
    var separatorInset: CGFloat = 20
    private var rules = "none"
    private var originY: CGFloat = 0
    /// The ink layers keep their places (highlighters at the back, pens in front of the boxes) when a box is brought forward.
    var onReorder: (() -> Void)?

    override func bringSubviewToFront(_ view: UIView) {
        super.bringSubviewToFront(view)
        onReorder?()
    }

    func configure(rules: String, originY: CGFloat) {
        guard rules != self.rules || originY != self.originY else { return }
        self.rules = rules
        self.originY = originY
        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        separatorColor.setFill()
        for y in separators { UIRectFill(CGRect(x: separatorInset, y: y, width: bounds.width - separatorInset * 2, height: 1)) }
        guard rules == "lines" || rules == "grid" else { return }
        ruleColor.setFill()
        let step = Self.rule
        let top = originY + 7
        var y = top + step - 1
        while y < bounds.maxY {
            if y + 1 >= rect.minY && y <= rect.maxY { UIRectFill(CGRect(x: rect.minX, y: y, width: rect.width, height: 1)) }
            y += step
        }
        if rules == "grid" {
            var x: CGFloat = 0
            while x < bounds.maxX {
                if x + 1 >= rect.minX && x <= rect.maxX { UIRectFill(CGRect(x: x, y: max(top, rect.minY), width: 1, height: max(rect.maxY - max(top, rect.minY), 0))) }
                x += step
            }
        }
    }
}

// MARK: Dropping pictures and files

/// Pictures and files dropped on a box (Photos, Files, another app, split view): uploaded and inserted at the drop point.
extension PageScrollView: UIDropInteractionDelegate {
    func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
        writeHost != nil && session.items.contains { PlatformMedia.wants($0.itemProvider) }
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
        let p = session.location(in: surface)
        return UIDropProposal(operation: box(at: p) != nil || editing != nil ? .copy : .cancel)
    }

    func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
        let p = session.location(in: surface)
        guard let target = box(at: p) ?? editing else { return }
        let providers = session.items.map(\.itemProvider).filter(PlatformMedia.wants)
        guard !providers.isEmpty else { return }
        let local = target.convert(p, from: surface)
        beginEditing(target, at: target.bounds.contains(local) ? local : nil) {
            PlatformMedia.load(providers) { MediaHub.shared.upload($0, into: target) }
        }
    }
}

/// The page title's text view: Return goes to the first box, a pasted line break is flattened, the end of editing saves the title.
final class TitleFieldDelegate: NSObject, UITextViewDelegate {
    weak var owner: PageScrollView?

    func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
        if text == "\n" {
            owner?.titleReturned()
            return false
        }
        if text.contains("\n") {
            let flat = text.replacingOccurrences(of: "\n", with: " ")
            textView.textStorage.replaceCharacters(in: range, with: NSAttributedString(string: flat, attributes: textView.typingAttributes))
            owner?.titleChanged()
            return false
        }
        return true
    }

    func textViewDidChange(_ textView: UITextView) { owner?.titleChanged() }
    func textViewDidEndEditing(_ textView: UITextView) { owner?.titleEnded() }
}

// MARK: Context menu of a box

extension PageScrollView: UIContextMenuInteractionDelegate {
    /// Long-press (or right-click) on a box that is not being edited: Copy, Cut, Duplicate, Paste, Delete.
    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        guard !InkTool.shared.inking else { return nil }
        let p = interaction.location(in: surface)
        // A long press on a link: the same choices as its bubble.
        if let box = box(at: p) {
            let local = interaction.location(in: box)
            if let hit = box.linkTarget(at: local) {
                return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self, weak box] _ in
                    guard let self, let box else { return nil }
                    return UIMenu(children: self.linkActions(box, hit.target, at: local))
                }
            }
        }
        guard host != nil else { return nil }
        if let editing, editing.frame.contains(p) { return nil }
        let views = surface.subviews.reversed().compactMap { $0 as? BoxTextView }
        // Only the box's top bar or its edges select the whole box: a long press on its text selects a word (`textPress`).
        guard let view = views.first(where: { $0 !== editing && boxMenuZone($0.frame, p) }) else { return nil }
        select(view.boxId)
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
            guard let self else { return nil }
            let copy = UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { _ in self.copy(nil) }
            // View only (audit #2): nothing that changes the page.
            guard self.canEdit else { return UIMenu(children: [copy]) }
            var items: [UIAction] = [
                copy,
                UIAction(title: "Cut", image: UIImage(systemName: "scissors")) { _ in self.cut(nil) },
                UIAction(title: "Duplicate", image: UIImage(systemName: "plus.square.on.square")) { _ in self.duplicateSelected() },
            ]
            if BoxClipboard.canPaste {
                items.append(UIAction(title: "Paste", image: UIImage(systemName: "doc.on.clipboard")) { _ in self.paste(nil) })
            }
            items.append(UIAction(title: "Delete", image: UIImage(systemName: "trash"), attributes: .destructive) { _ in self.deleteSelected() })
            return UIMenu(children: items)
        }
    }
}

// MARK: Print and Save as PDF

extension PageScrollView {
    /// The canvas on screen now (the page being shown), for Print and Save as PDF.
    static weak var current: PageScrollView?

    /// `body` once every PDF printout page has its picture (they load lazily, near the visible area only), so Print and Save as
    /// PDF show all of them; at once on a page without printouts.
    /// The boxes' pictures are waited for too (an unseen page has not fetched them yet).
    func withPrintoutsLoaded(_ body: @escaping () -> Void) {
        printoutLayer.loadAll(images: boxViews.values.flatMap(\.imageSources)) { [weak self] in
            self?.layoutIfNeeded()
            body()
        }
    }

    /// The box selected as a whole (its outline), for "Print the selected box".
    var selectedBoxId: String? { selected }

    /// The page as a PDF: the canvas (title, boxes, ink) laid on pages 612 × 792 pt with 36 pt margins, scaled down to the page's
    /// width and cut into pages. White paper; with the page colour (or in the dark theme, so the text can be read) on its colour.
    func pdfData(colour: Bool) -> Data? {
        let data = renderPDF(colour: colour, vector: false)
        let text = ([titleField.text ?? ""] + boxViews.values.map { $0.shownText }).joined(separator: " ")
        if let data, PDFText.carries(data, text: text) { return data }
        // The layer render gave a picture of the text: draw the views one by one, so the text is drawn as text.
        // Only when it is clearly better: the view-by-view draw leaves out layer content (ink, shapes), so the layer render stays
        // the page unless the redraw has the page's words as text.
        guard let redrawn = renderPDF(colour: colour, vector: true), PDFText.carries(redrawn, text: text) else { return data }
        return redrawn
    }

    private func renderPDF(colour: Bool, vector: Bool) -> Data? {
        stopEditing()
        _ = titleField.resignFirstResponder()
        let content = surface.bounds
        guard content.width > 1, content.height > 1 else { return nil }
        let page = CGRect(x: 0, y: 0, width: 612, height: 792)
        let inner = page.insetBy(dx: 36, dy: 36)
        let scale = min(1, inner.width / content.width)
        let span = inner.height / scale
        let pages = max(1, Int(ceil(content.height / span)))
        let fill: UIColor? = (colour || palette.isDark) ? palette.bg : nil
        // "Add icon" is an editing hint, not part of the page.
        let hideAdd = !addIcon.isHidden && (icon ?? "").isEmpty
        if hideAdd { addIcon.isHidden = true }
        defer { if hideAdd { addIcon.isHidden = false } }
        return UIGraphicsPDFRenderer(bounds: page).pdfData { ctx in
            for i in 0..<pages {
                ctx.beginPage()
                let cg = ctx.cgContext
                if let fill {
                    fill.setFill()
                    cg.fill(page)
                }
                cg.saveGState()
                cg.clip(to: inner)
                cg.translateBy(x: inner.minX, y: inner.minY)
                cg.scaleBy(x: scale, y: scale)
                cg.translateBy(x: 0, y: -CGFloat(i) * span)
                if vector { PDFPaint.tree(surface, cg) } else { surface.layer.render(in: cg) }
                cg.restoreGState()
            }
        }
    }
}

/// Print and Save as PDF of the page on screen (the page menu and the ribbon).
enum PagePrinter {
    /// The box selected as a whole on the page on screen.
    static var selectedBox: String? { PageScrollView.current?.selectedBoxId }

    /// The print sheet (AirPrint) for the page. False: no page to print.
    @discardableResult
    static func print(title: String, colour: Bool) -> Bool {
        guard let view = PageScrollView.current else { return false }
        var ok = true
        view.withPrintoutsLoaded {
            if let data = view.pdfData(colour: colour) { printPDF(data, title: title) } else { ok = false }
        }
        return ok
    }

    /// The print sheet for a PDF made here.
    @discardableResult
    static func printPDF(_ data: Data, title: String) -> Bool {
        let info = UIPrintInfo(dictionary: nil)
        info.outputType = .general
        info.jobName = title.isEmpty ? "Untitled" : title
        let controller = UIPrintInteractionController.shared
        controller.printInfo = info
        controller.printingItem = data
        guard let top = FileExport.topViewController() else { return false }
        // On the iPad the print sheet is a popover: anchor it in the middle of the screen.
        controller.present(from: CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 1, height: 1), in: top.view, animated: true, completionHandler: nil)
        return true
    }

    /// The print sheet for the selection only ("Print selection"): the page's title, then the selected content as HTML.
    @discardableResult
    static func printSelection(title: String, html: String, text: String) -> Bool {
        let info = UIPrintInfo(dictionary: nil)
        info.outputType = .general
        info.jobName = title.isEmpty ? "Untitled" : title
        let formatter = UIMarkupTextPrintFormatter(markupText: SelectionMarkup.page(title: title, html: html, text: text))
        formatter.perPageContentInsets = UIEdgeInsets(top: 54, left: 54, bottom: 54, right: 54)
        let controller = UIPrintInteractionController.shared
        controller.printInfo = info
        controller.printFormatter = formatter
        guard let top = FileExport.topViewController() else { return false }
        controller.present(from: CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 1, height: 1), in: top.view, animated: true, completionHandler: nil)
        return true
    }

    /// A PDF of the page to the share sheet (Save to Files, AirDrop, Mail …).
    @discardableResult
    static func savePDF(title: String, colour: Bool) -> Bool {
        guard let view = PageScrollView.current else { return false }
        var ok = true
        view.withPrintoutsLoaded {
            guard let data = view.pdfData(colour: colour) else { ok = false; return }
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(FileExport.fileName(title, ext: "pdf"))
            do { try data.write(to: url, options: .atomic) } catch { ok = false; return }
            FileExport.share(file: url)
        }
        return ok
    }

    /// A page that isn't on screen as a PDF, for printing a section or notebook: an unseen canvas, read-only, on white paper.
    /// `done` gets it once its PDF printout pages have loaded.
    static func pdf(of page: PageSnapshot, done: @escaping (Data?) -> Void) {
        let shown = PageScrollView.current
        let view = PageScrollView()
        view.frame = CGRect(x: 0, y: 0, width: 820, height: 1000)
        view.setHeader(title: page.title.isEmpty ? "Untitled" : page.title, subline: "", palette: .light, showAddIcon: false, icon: nil)
        view.show(page, host: nil)
        view.layoutIfNeeded()
        PageScrollView.current = shown
        view.withPrintoutsLoaded { done(view.pdfData(colour: false)) }
    }
}

extension PageScrollView: UIEditMenuInteractionDelegate {
    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
                             suggestedActions: [UIMenuElement]) -> UIMenu? {
        guard interaction === linkBubble, let link = bubbleLink else { return nil }
        return UIMenu(children: linkActions(link.box, link.target, at: link.point))
    }
}

/// The iPad pointer over the ⋮⋮ block handle: the handle lifts (the system's effect for things that can be picked up and
/// moved); iPadOS has no grab/grabbing pointer shape like the Mac's open and closed hand.
private final class GripPointer: NSObject, UIPointerInteractionDelegate {
    static let shared = GripPointer()

    func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
        guard let view = interaction.view, view.window != nil else { return nil }
        return UIPointerStyle(effect: .lift(UITargetedPreview(view: view)))
    }
}

extension UIResponder {
    private static weak var nvFound: UIResponder?

    /// The first responder of the app (UIKit has no getter: an action sent to nil lands on it). With nothing focused the
    /// action may reach the window or the application instead, so callers look for a view other than a window.
    static var nvCurrentFirst: UIResponder? {
        nvFound = nil
        UIApplication.shared.sendAction(#selector(UIResponder.nvCaptureFirst), to: nil, from: nil, for: nil)
        return nvFound
    }

    @objc private func nvCaptureFirst() { UIResponder.nvFound = self }
}

// MARK: Find in page (PageFind.swift)

extension PageScrollView {
    /// Every match of `query` (case and accents ignored) in the boxes, in reading order (top to bottom, then left to right, as
    /// drawn); each box draws its own. Nothing when this canvas is not on screen.
    func findAll(_ query: String) -> [PageFind.Match] {
        let shown = window != nil
        let order = boxViews.sorted { a, b in
            let fa = a.value.frame, fb = b.value.frame
            return fa.minY != fb.minY ? fa.minY < fb.minY : fa.minX < fb.minX
        }
        var out: [PageFind.Match] = []
        for (id, view) in order {
            let ranges = shown && view.superview != nil ? FindRules.ranges(of: query, in: view.shownText) : []
            view.findMatches = ranges
            view.findCurrent = nil
            out += ranges.map { PageFind.Match(box: id, range: $0) }
        }
        return out
    }

    /// Mark `match` as the current one and scroll it into view.
    func showFind(_ match: PageFind.Match?) {
        for (id, view) in boxViews { view.findCurrent = id == match?.box ? match?.range : nil }
        guard let match else { return }
        reveal(boxId: match.box, offset: match.range.location, caret: false, onlyIfHidden: true)
    }

    /// The find bar closed: no highlights left.
    func clearFind() {
        for view in boxViews.values {
            view.findMatches = []
            view.findCurrent = nil
        }
    }
}

// MARK: Pictures (docs/design/images.md phase B)

/// A picture being dragged (a long press on it, then a move): see `PageScrollView.picturePressed`.
private struct PictureDrag {
    let box: BoxTextView
    let media: BoxMedia
    /// Where the press was and where the picture was drawn then (surface coordinates).
    let start: CGPoint
    let picture: CGRect
    /// The picture is a picture box's: the box moves with the finger.
    let isBox: Bool
    /// The box's place when the drag started (its drawn y) and its stored y.
    let x: Double
    let y: Double
    let storedY: Double
    var moved = false
    var ghost: UIImageView?
    var target: (view: BoxTextView, offset: Int, after: Bool)?
}

extension PageScrollView {
    fileprivate func setUpPicturePress() {
        picturePress.addTarget(self, action: #selector(picturePressed(_:)))
        picturePress.minimumPressDuration = 0.3
        picturePress.accepts = { [weak self] touch in
            guard let self else { return false }
            return self.pictureHit(touch.location(in: self.surface)) != nil
        }
        addGestureRecognizer(picturePress)
    }

    /// The top-level picture under `p` (surface coordinates) that a long press can drag: not a selected picture's resize handle.
    private func pictureHit(_ p: CGPoint) -> (box: BoxTextView, media: BoxMedia)? {
        guard writeHost != nil, !stacked, !InkTool.shared.inking, !PickMode.on, drag == nil, pictureDrag == nil else { return nil }
        if let page = MediaHub.shared.pageId, NoteTasks.shared.selectMode(on: page) { return nil }
        guard let box = box(at: p) else { return nil }
        let local = box.convert(p, from: surface)
        guard box.imageHandle(at: local) == nil, let m = box.mediaItem(at: local), ImageBeside.isTopLevelImage(m) else { return nil }
        return (box, m)
    }

    /// Read the page's picture boxes (core's `pictureBoxIds()`) and lay the boxes out again when they changed. After each
    /// `show` and each picture move; only the latest read counts.
    private func refreshPictureBoxes() {
        guard let live = host as? LivePageModel else {
            if !pictureIds.isEmpty {
                pictureIds = []
                relayout()
            }
            return
        }
        pictureReads += 1
        let read = pictureReads, page = shownID
        live.readPictureBoxIds { [weak self] ids in
            guard let self, self.pictureReads == read, self.shownID == page, ids != self.pictureIds else { return }
            self.pictureIds = ids
            self.relayout()
        }
    }

    /// A picture box's frame (surface coordinates): its picture's top-left at `origin` (the box's x, y), as wide and tall as
    /// the picture (empty lines after it are not shown). Nil for any other box.
    private func pictureFrame(_ view: BoxTextView, at origin: CGPoint) -> CGRect? {
        guard pictureIds.contains(view.boxId), let pic = view.pictureRect else { return nil }
        return CGRect(x: origin.x - pic.minX, y: origin.y - pic.minY,
                      width: pic.maxX + BoxTextView.pad.right, height: pic.maxY + BoxTextView.pad.bottom)
    }

    /// The selected picture's edit-menu actions: "Float on Page" for a picture in a box's text, "Put Back in Text" for a
    /// picture box's.
    private func pictureMenuActions(_ box: BoxTextView, _ m: BoxMedia) -> [UIMenuElement] {
        guard writeHost != nil, !stacked, ImageBeside.isTopLevelImage(m) else { return [] }
        if pictureIds.contains(box.boxId) {
            return [UIAction(title: "Put Back in Text", image: UIImage(systemName: "text.below.photo")) { [weak self, weak box] _ in
                guard let self, let box else { return }
                self.putBackPicture(box, m)
            }]
        }
        return [UIAction(title: "Float on Page", image: UIImage(systemName: "photo.on.rectangle")) { [weak self, weak box] _ in
            guard let self, let box else { return }
            self.floatPicture(box, m)
        }]
    }

    /// "Float on Page": the picture leaves the text for a picture box of its own, where it is drawn now.
    private func floatPicture(_ box: BoxTextView, _ m: BoxMedia) {
        guard let r = box.mediaRect(m) else { return }
        let target = PictureMoves.canvasTarget(surface.convert(r, from: box), origin: CGPoint(x: Self.originX, y: originYNow))
        let boxId = box.boxId
        stopEditing(drop: false)
        pictureIndex(box, m) { [weak self] index in
            guard let self else { return }
            guard let index else {
                self.notify?("Couldn\u{2019}t move the picture")
                return
            }
            self.runPictureMove(from: boxId, index: index, to: target)
        }
    }

    /// "Put Back in Text": the picture goes into the topmost other box under its top-left (else the page's wide box, else
    /// the nearest), before the first line below the picture's top; its picture box goes.
    private func putBackPicture(_ box: BoxTextView, _ m: BoxMedia) {
        guard let r = box.mediaRect(m) else { return }
        let topLeft = surface.convert(r, from: box).origin
        let candidates: [PictureMoves.Candidate] = boxes.compactMap { b in
            guard b.id != box.boxId, let view = boxViews[b.id], view.superview != nil else { return nil }
            return PictureMoves.Candidate(id: b.id, rect: view.frame, z: b.z, wide: b.wide)
        }
        guard let id = PictureMoves.putBackTarget(topLeft, among: candidates), let target = boxViews[id] else {
            notify?("There is no text to put the picture back in")
            return
        }
        let boxId = box.boxId
        stopEditing(drop: false)
        pictureIndex(box, m) { [weak self] from in
            guard let self else { return }
            guard let from else {
                self.notify?("Couldn\u{2019}t move the picture")
                return
            }
            self.openForEdit(target) { [weak self] opened in
                guard let self else { return }
                guard let opened else {
                    self.notify?("Couldn\u{2019}t move the picture")
                    return
                }
                // The line at the picture's top: before it when the picture's top is above that line, else after it.
                let p = self.surface.convert(topLeft, to: opened)
                let y = min(max(p.y, 1), max(opened.bounds.height - 1, 1))
                let offset = opened.offset(at: CGPoint(x: max(p.x, 4), y: y))
                let after = p.y >= opened.lineRect(at: offset).minY
                guard let index = PictureMoves.blockIndex(opened.editor, offset: offset, after: after) else {
                    self.notify?("Couldn\u{2019}t move the picture")
                    return
                }
                self.runPictureMove(from: boxId, index: from, to: .inBox(boxId: id, index: index))
            }
        }
    }

    /// The top-level block index of picture `m` in `box` (opening the box's session when it has none).
    private func pictureIndex(_ box: BoxTextView, _ m: BoxMedia, _ done: @escaping (UInt32?) -> Void) {
        openForEdit(box) { opened in
            done(opened.flatMap { PictureMoves.blockIndex($0.editor, offset: m.offset, after: false) })
        }
    }

    /// Core's `moveImage` (one page-undo step), then the page as it is now: the open boxes' text, the picture boxes and the
    /// undo buttons.
    private func runPictureMove(from id: String, index: UInt32, to target: ImageTarget) {
        guard let host = writeHost else { return }
        PictureMoves.move(host, from: id, index: index, to: target) { [weak self] problem in
            guard let self else { return }
            if let problem { self.notify?(problem) }
            self.remoteChanged()
            self.refreshPictureBoxes()
            PageHistory.shared.refresh()
            // With no box edited after the move, the page takes the keyboard: Cmd-Z (its keyCommands) takes the move back.
            if self.editing == nil {
                let took = self.isFirstResponder || self.becomeFirstResponder()
                BddTrace.note("moved:first=\(took)")
            }
        }
    }

    /// A picture box whose picture was deleted (Delete on the selected picture) goes too: nothing is left in it.
    private func pictureBoxEmptied(_ box: BoxTextView) {
        guard pictureIds.contains(box.boxId), box === editing, box.editor != nil,
              box.shownText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        DispatchQueue.main.async { [weak self, weak box] in
            guard let self, let box, box === self.editing,
                  box.shownText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            self.pictureIds.remove(box.boxId)
            self.stopEditing()
        }
    }

    /// Whether `p` (surface coordinates) is over the blank part of a text box: more than `ImageBeside.gap` right of the
    /// drawn text on the rows at and around it. A picture let go there floats on the canvas instead of going into the text.
    private func overBlankOfText(_ view: BoxTextView, _ p: CGPoint) -> Bool {
        let local = surface.convert(p, to: view)
        guard let end = view.textEndX(near: local) else { return false }
        return local.x > end + ImageBeside.gap
    }

    /// A long press on a top-level picture. Released without a move: the picture is selected with its edit menu (Float on
    /// Page or Put Back in Text). Dragged past `PictureMoves.dragSlop`: a picture box moves with the finger; a picture in a
    /// box's text follows it as a ghost, with the drop line over the text under the finger. Released over a box's text the
    /// picture goes in there (`.inBox`), on empty canvas it floats there (`.canvas`; a picture box just stays where it was
    /// dropped). A cancelled gesture puts everything back.
    @objc private func picturePressed(_ press: UILongPressGestureRecognizer) {
        let p = press.location(in: surface)
        switch press.state {
        case .began:
            guard let hit = pictureHit(p), let r = hit.box.mediaRect(hit.media) else { return }
            let stored = boxes.first { $0.id == hit.box.boxId }
            pictureDrag = PictureDrag(box: hit.box, media: hit.media, start: p, picture: surface.convert(r, from: hit.box),
                                      isBox: pictureIds.contains(hit.box.boxId), x: stored?.x ?? 0,
                                      y: Double(drawnY[hit.box.boxId] ?? CGFloat(stored?.y ?? 0)), storedY: stored?.y ?? 0)
        case .changed:
            guard var d = pictureDrag else { return }
            if !d.moved {
                guard hypot(p.x - d.start.x, p.y - d.start.y) > PictureMoves.dragSlop else { return }
                d.moved = true
                hideToolbar()
                if d.isBox {
                    bringToFront(d.box.boxId)
                } else {
                    d.ghost = pictureGhost(d.box, d.box.convert(d.picture, from: surface), at: d.picture)
                }
            }
            let dx = p.x - d.start.x, dy = p.y - d.start.y
            if d.isBox {
                geometry.moveBox(d.box.boxId, x: max(d.x + Double(dx), 0), y: max(d.y + Double(dy), 0))
                boxes = geometry.apply(to: pageBoxes)
                relayout()
            }
            d.ghost?.frame = d.picture.offsetBy(dx: dx, dy: dy)
            // The text under the finger (not a picture box, not the one being dragged): the drop line there.
            let dragged = d.box, isBox = d.isBox
            let under = surface.subviews.reversed().compactMap { $0 as? BoxTextView }.first { ($0 !== dragged || !isBox) && $0.frame.contains(p) }
            // The blank part of a text box (well right of its text, e.g. the page's wide box) is canvas: the picture floats there.
            if let under, !pictureIds.contains(under.boxId), !overBlankOfText(under, p) {
                let t = blockTarget(under, surface.convert(p, to: under))
                d.target = (under, t.offset, t.after)
                lookDropLine(under, t)
            } else {
                d.target = nil
                dropLine.isHidden = true
            }
            pictureDrag = d
        case .ended:
            pictureDropped(cancelled: false)
        case .cancelled, .failed:
            pictureDropped(cancelled: true)
        default:
            break
        }
    }

    private func pictureDropped(cancelled: Bool) {
        guard let d = pictureDrag else { return }
        pictureDrag = nil
        let ghostFrame = d.ghost?.frame ?? d.picture
        d.ghost?.removeFromSuperview()
        dropLine.isHidden = true
        let box = d.box, m = d.media, boxId = d.box.boxId
        guard d.moved else {
            guard !cancelled else { return }
            // A long press without a move: the picture is selected, with its edit menu.
            if selected != nil { select(nil) }
            if box === editing {
                box.selectPicture(m)
            } else {
                let local = box.convert(d.start, from: surface)
                beginEditing(box, at: local) { [weak box] in box?.selectPicture(m) }
            }
            return
        }
        // The picture box back where it was (cancelled, or its picture goes into text and core removes the box).
        if d.isBox, cancelled || d.target != nil {
            geometry.moveBox(boxId, x: d.x, y: d.storedY)
            boxes = geometry.apply(to: pageBoxes)
            relayout()
        }
        if cancelled { return }
        if let target = d.target {
            stopEditing(drop: false)
            pictureIndex(box, m) { [weak self] index in
                guard let self else { return }
                guard let index else {
                    self.notify?("Couldn\u{2019}t move the picture")
                    return
                }
                self.openForEdit(target.view) { [weak self] opened in
                    guard let self else { return }
                    guard let opened, let at = PictureMoves.blockIndex(opened.editor, offset: target.offset, after: target.after) else {
                        self.notify?("Couldn\u{2019}t move the picture")
                        return
                    }
                    // Dropped just before or after itself: nothing moves.
                    if opened.boxId == boxId, at == index || at == index + 1 { return }
                    self.runPictureMove(from: boxId, index: index, to: .inBox(boxId: opened.boxId, index: at))
                }
            }
            return
        }
        if d.isBox {
            // Empty canvas: the picture box stays where it was dropped.
            geometry.commit(boxId)
            return
        }
        let to = PictureMoves.canvasTarget(ghostFrame, origin: CGPoint(x: Self.originX, y: originYNow))
        stopEditing(drop: false)
        pictureIndex(box, m) { [weak self] index in
            guard let self else { return }
            guard let index else {
                self.notify?("Couldn\u{2019}t move the picture")
                return
            }
            self.runPictureMove(from: boxId, index: index, to: to)
        }
    }

    /// The picture as it is drawn (`rect`, the box's coordinates), half see-through, at `frame` (surface coordinates): what
    /// follows the finger in a drag.
    private func pictureGhost(_ box: BoxTextView, _ rect: CGRect, at frame: CGRect) -> UIImageView {
        let image = UIGraphicsImageRenderer(bounds: rect).image { ctx in box.layer.render(in: ctx.cgContext) }
        let view = UIImageView(image: image)
        view.frame = frame
        view.alpha = 0.7
        view.isUserInteractionEnabled = false
        surface.addSubview(view)
        return view
    }
}
