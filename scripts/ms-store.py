#!/usr/bin/env python3
"""Microsoft Store submission API helper. Runs ONLY in CI (.github/workflows/microsoft-store.yml); stdlib only.

Actions:
  status         read-only: authenticate, read the app, its current/pending submission and its flights.
  list-flights   read-only: the package flights and their submissions.
  prepare-draft  creates a new submission by cloning the last published one (or, with REUSE_PENDING=true, updates the
                 pending PendingCommit draft): adds the MSIX packages found under PACKAGES_DIR (REMOVE_OLD_PACKAGES=true marks
                 the ones already there PendingDelete), sets "What's new" (releaseNotes) of every listing language from
                 RELEASE_NOTES_FILE and, if LISTING_FILE is set, listing text from that file. The desktop screenshots
                 of every listing language are replaced with docs/store/screenshots/windows/*.png (sent in the same
                 upload ZIP) unless SCREENSHOTS=0 or that folder is missing. Every new package version must
                 be higher than every package version already in the submission.
                 By default it does NOT commit: the draft waits for Devon's review and approval. Only COMMIT=true sends it
                 for certification; http() refuses any /commit URL otherwise.
  commit         commits the pending PendingCommit draft as it is (packages already uploaded by prepare-draft, nothing is
                 uploaded again) and follows its status. This is how an approved draft is submitted.
  delete-draft   deletes the pending draft named by SUBMISSION_ID, only if it is the app's pending PendingCommit draft
                 (never a published or committed submission). Needed when a draft's upload URL has expired.

Why the API must commit: the uploaded ZIP is only read when the API commits the submission. Until then Partner Center still
shows the OLD packages, and pressing Submit there would submit the draft without the new packages.

Environment (from GitHub secrets, never printed): MS_STORE_TENANT_ID, MS_STORE_CLIENT_ID, MS_STORE_CLIENT_SECRET,
MS_STORE_APP_ID (Store ID, falls back to 9P4N50QX0D51).
Docs: docs/store/windows-store-updates.md.
"""
import calendar
import io
import json
import os
import pathlib
import re
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

API = "https://manage.devcenter.microsoft.com/v1.0/my"
RESOURCE = "https://manage.devcenter.microsoft.com"
DEFAULT_APP_ID = "9P4N50QX0D51"
REPO = pathlib.Path(__file__).resolve().parent.parent
PACKAGE_EXTS = (".msix", ".msixbundle", ".msixupload", ".appx", ".appxbundle", ".appxupload")


def mask(value):
    if value:
        print(f"::add-mask::{value}", flush=True)


def fail(msg):
    print(f"::error::{msg}", flush=True)
    sys.exit(1)


def safe_url(url):
    return url.split("?", 1)[0]  # never print a query string (the upload URL carries a SAS token)


class ApiError(Exception):
    def __init__(self, status, body, url):
        super().__init__(f"HTTP {status} from {safe_url(url)}")
        self.status, self.body, self.url = status, body, url

    def describe(self):
        body = self.body.strip()
        try:
            j = json.loads(body)
            body = json.dumps(j, indent=2)[:3000]
        except ValueError:
            body = body[:1500]
        return f"HTTP {self.status} from {safe_url(self.url)}\n{body}"


def http(method, url, token=None, body=None, raw=None, headers=None, allow_commit=False):
    if safe_url(url).rstrip("/").lower().endswith("/commit") and not allow_commit:
        fail("refusing to call a /commit endpoint: only the commit action or prepare-draft with COMMIT=true submits")
    h = {"Accept": "application/json"}
    if token:
        h["Authorization"] = f"Bearer {token}"
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        h["Content-Type"] = "application/json"
    elif raw is not None:
        data = raw
    if headers:
        h.update(headers)
    req = urllib.request.Request(url, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            txt = r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        raise ApiError(e.code, e.read().decode("utf-8", "replace"), url) from None
    t = txt.strip()
    return json.loads(t) if t.startswith(("{", "[")) else t


def get(token, path):
    return http("GET", API + path, token)


# ---------------------------------------------------------------------------------------------------------------- auth

AAD_HINTS = {
    "AADSTS7000215": "Invalid client secret. MS_STORE_CLIENT_SECRET must be the secret VALUE, not the secret ID.",
    "AADSTS7000222": "The client secret has expired. Make a new one in Entra (App registrations > Certificates & secrets).",
    "AADSTS700016": "The client id is not an app in this tenant. Check MS_STORE_CLIENT_ID / MS_STORE_TENANT_ID.",
    "AADSTS90002": "Tenant not found. Check MS_STORE_TENANT_ID.",
    "AADSTS900023": "The tenant id is malformed. Check MS_STORE_TENANT_ID.",
    "AADSTS50034": "The tenant/user does not exist. Check MS_STORE_TENANT_ID.",
}


def get_token():
    tenant = os.environ.get("MS_STORE_TENANT_ID", "").strip()
    client = os.environ.get("MS_STORE_CLIENT_ID", "").strip()
    secret = os.environ.get("MS_STORE_CLIENT_SECRET", "").strip()
    missing = [n for n, v in (("MS_STORE_TENANT_ID", tenant), ("MS_STORE_CLIENT_ID", client),
                              ("MS_STORE_CLIENT_SECRET", secret)) if not v]
    if missing:
        fail("missing secrets: " + ", ".join(missing))
    mask(secret)
    form = urllib.parse.urlencode({"grant_type": "client_credentials", "client_id": client,
                                   "client_secret": secret, "resource": RESOURCE}).encode()
    url = f"https://login.microsoftonline.com/{urllib.parse.quote(tenant)}/oauth2/token"
    req = urllib.request.Request(url, data=form, method="POST",
                                 headers={"Content-Type": "application/x-www-form-urlencoded"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            j = json.loads(r.read())
    except urllib.error.HTTPError as e:
        txt = e.read().decode("utf-8", "replace")
        print(f"AUTH FAILED: HTTP {e.code} from login.microsoftonline.com/<tenant>/oauth2/token")
        try:
            j = json.loads(txt)
        except ValueError:
            fail("token endpoint answered with non-JSON: " + txt[:500])
        desc = (j.get("error_description") or "").splitlines()
        print(f"  error:       {j.get('error')}")
        print(f"  description: {desc[0] if desc else ''}")
        for code, hint in AAD_HINTS.items():
            if code in (desc[0] if desc else ""):
                print(f"  hint:        {hint}")
        fail("could not get an Entra token for the Microsoft Store API")
    token = j.get("access_token")
    if not token:
        fail("token endpoint answered without an access_token")
    mask(token)
    print(f"AUTH OK: Entra token for {RESOURCE} (expires in {j.get('expires_in')} s)")
    return token


def app_id():
    return os.environ.get("MS_STORE_APP_ID", "").strip() or DEFAULT_APP_ID


def explain_api_error(e, what):
    print(f"API ERROR while {what}:\n{e.describe()}")
    if e.status in (401, 403):
        print("  hint: the token is valid for Entra but Partner Center does not accept it. In Partner Center: Account settings >"
              " User management > Microsoft Entra applications: the app (client id) must be ADDED there and given the"
              " Manager (or Developer) role, and the Partner Center account must be associated with this Entra tenant"
              " (Account settings > Tenants).")
    elif e.status == 404:
        print("  hint: the app id is not visible to this Entra app. Check MS_STORE_APP_ID (Store ID 9P4N50QX0D51) and that"
              " the Entra app was added to the SAME Partner Center account that owns Notivelo.")


# --------------------------------------------------------------------------------------------------------- read helpers

def summarize_submission(sub, label, packages_key="applicationPackages"):
    mask(sub.get("fileUploadUrl"))
    print(f"\n--- {label}: submission {sub.get('id')} ---")
    print(f"  status:            {sub.get('status')}")
    details = sub.get("statusDetails") or {}
    for kind in ("errors", "warnings"):
        for item in details.get(kind) or []:
            print(f"  {kind[:-1]}: {item.get('code')}: {item.get('details')}")
    for rep in details.get("certificationReports") or []:
        print(f"  certification report: {rep.get('date')} (link not printed)")
    for k in ("targetPublishMode", "targetPublishDate", "visibility", "applicationCategory",
              "automaticBackupEnabled", "canInstallOnRemovableMedia", "isGameDvrEnabled", "enterpriseLicensing",
              "allowTargetFutureDeviceFamilies", "friendlyName", "flightId"):
        if k in sub:
            print(f"  {k + ':':<18} {sub.get(k)}")
    pricing = sub.get("pricing") or {}
    if pricing:
        print(f"  pricing:           priceId={pricing.get('priceId')} trial={pricing.get('trialPeriod')}"
              f" marketSpecificPricings={len(pricing.get('marketSpecificPricings') or {})}")
    pkgs = sub.get(packages_key) or []
    print(f"  packages ({len(pkgs)}):")
    for p in pkgs:
        print(f"    - {p.get('fileName')}  version={p.get('version')}  arch={p.get('architecture')}"
              f"  status={p.get('fileStatus')}  families={p.get('targetDeviceFamilies')}")
    listings = sub.get("listings")
    if listings is not None:
        langs = sorted(listings)
        print(f"  listing languages ({len(langs)}): {', '.join(langs) or '(none)'}")
        for lang in langs:
            base = (listings[lang] or {}).get("baseListing") or {}
            print(f"    {lang}: title={base.get('title')!r} description={len(base.get('description') or '')} chars"
                  f" features={len(base.get('features') or [])} keywords={len(base.get('keywords') or [])}"
                  f" images={len(base.get('images') or [])}")


def read_app(token, aid):
    try:
        return get(token, f"/applications/{aid}")
    except ApiError as e:
        explain_api_error(e, "reading the application")
        try:
            apps = get(token, "/applications?top=20")
            ids = [a.get("id") for a in apps.get("value", [])]
            print(f"  this Entra app can see {apps.get('totalCount', len(ids))} application(s): {ids}")
        except ApiError as e2:
            print(f"  listing applications also failed: HTTP {e2.status}")
        sys.exit(1)


def show_flights(token, aid, detail):
    try:
        flights = get(token, f"/applications/{aid}/listflights").get("value", [])
    except ApiError as e:
        explain_api_error(e, "listing package flights")
        return False
    print(f"\n=== package flights: {len(flights)} ===")
    if not flights:
        print("  (none) Flights and their flight groups are created in Partner Center; the API has no call to list or create"
              " flight GROUPS (known customer groups), only to read which group ids a flight uses.")
    for f in flights:
        print(f"  - {f.get('friendlyName')!r} flightId={f.get('flightId')} groupIds={f.get('groupIds')}"
              f" rankHigherThan={f.get('rankHigherThan')}")
        for key, label in (("lastPublishedFlightSubmission", "last published"), ("pendingFlightSubmission", "pending")):
            ref = f.get(key)
            print(f"      {label}: {ref.get('id') if ref else '(none)'}")
            if ref and detail:
                try:
                    sub = get(token, f"/applications/{aid}/flights/{f.get('flightId')}/submissions/{ref['id']}")
                    summarize_submission(sub, f"flight {f.get('friendlyName')!r} {label}", "flightPackages")
                except ApiError as e:
                    explain_api_error(e, f"reading flight submission {ref['id']}")
    return True


def cmd_status(token):
    aid = app_id()
    app = read_app(token, aid)
    print("\n=== application ===")
    for k in ("id", "primaryName", "packageFamilyName", "packageIdentityName", "publisherName", "firstPublishedDate",
              "hasAdvancedListingPermission"):
        print(f"  {k + ':':<30} {app.get(k)}")
    last, pending = app.get("lastPublishedApplicationSubmission"), app.get("pendingApplicationSubmission")
    print(f"  {'lastPublishedApplicationSubmission:':<30} {last.get('id') if last else '(none)'}")
    print(f"  {'pendingApplicationSubmission:':<30} {pending.get('id') if pending else '(none)'}")
    if not last and not pending:
        print("\n  NO SUBMISSION EXISTS YET. Microsoft requires the FIRST submission to be created (and pricing, availability,"
              " age rating set) in the Partner Center website; the API can only clone an existing one afterwards.")
    elif not last:
        print("\n  The app has never been published. A submission exists, so the API can work with it, but a new API"
              " submission can only be created once one submission has been made in Partner Center.")
    for ref, label in ((last, "current (last published)"), (pending, "pending")):
        if not ref:
            continue
        try:
            sub = get(token, f"/applications/{aid}/submissions/{ref['id']}")
            summarize_submission(sub, label)
            st = get(token, f"/applications/{aid}/submissions/{ref['id']}/status")
            print(f"  status endpoint:   {st.get('status')}")
        except ApiError as e:
            explain_api_error(e, f"reading submission {ref['id']}")
    show_flights(token, aid, detail=False)
    print("\nSTATUS OK (read-only, nothing was changed)")


def cmd_list_flights(token):
    aid = app_id()
    read_app(token, aid)
    if not show_flights(token, aid, detail=True):
        sys.exit(1)
    print("\nLIST-FLIGHTS OK (read-only, nothing was changed)")


# -------------------------------------------------------------------------------------------------------- prepare-draft

# Partner Center > Notivelo > Product identity. apps/windows/Notivelo.Identity.props (NvStoreIdentityName / NvStorePublisher)
# holds the same values; it is read when this checkout has it (rewrite/native), else these are used (main has no apps/windows yet).
STORE_IDENTITY_NAME = "DevonSwartzentruber.Notivelo"
STORE_PUBLISHER = "CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C"


def expected_identity():
    path = REPO / "apps/windows/Notivelo.Identity.props"
    if not path.exists():
        return STORE_IDENTITY_NAME, STORE_PUBLISHER
    props = path.read_text(encoding="utf-8")
    name = re.search(r"<NvStoreIdentityName>([^<]+)</NvStoreIdentityName>", props)
    pub = re.search(r"<NvStorePublisher>([^<]+)</NvStorePublisher>", props)
    if not (name and pub):
        return STORE_IDENTITY_NAME, STORE_PUBLISHER
    return name.group(1).strip(), pub.group(1).strip()


def version_tuple(v):
    try:
        return tuple(int(x) for x in (v or "").split("."))
    except ValueError:
        return ()


def manifest_identities(data, depth=0):
    """Yields (Name, Publisher, Version) of every Identity found in a package/bundle/upload (zip) file."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = z.namelist()
        for m in ("AppxManifest.xml", "AppxMetadata/AppxBundleManifest.xml"):
            if m in names:
                xml = z.read(m).decode("utf-8", "replace")
                ident = re.search(r"<Identity\b([^>]*)>", xml)
                if ident:
                    attrs = dict(re.findall(r'(\w+)="([^"]*)"', ident.group(1)))
                    yield attrs.get("Name"), attrs.get("Publisher"), attrs.get("Version"), m
                return
        if depth < 2:
            for n in names:
                if n.lower().endswith(PACKAGE_EXTS):
                    yield from manifest_identities(z.read(n), depth + 1)


def collect_packages(folder):
    want_name, want_pub = expected_identity()
    files = sorted(p for p in pathlib.Path(folder).rglob("*") if p.is_file() and p.suffix.lower() in PACKAGE_EXTS)
    if not files:
        fail(f"no {'/'.join(PACKAGE_EXTS)} files found in the downloaded artifacts")
    seen = {}
    versions = set()
    for f in files:
        if f.name in seen:
            fail(f"two packages share the file name {f.name} ({seen[f.name]} and {f}); the upload ZIP needs unique names")
        seen[f.name] = f
        ids = list(manifest_identities(f.read_bytes()))
        if not ids:
            fail(f"{f.name}: no AppxManifest.xml / AppxBundleManifest.xml Identity found")
        for name, pub, ver, where in ids:
            print(f"  {f.name}: {where} Name={name} Publisher={pub} Version={ver}")
            versions.add(ver)
            if len(version_tuple(ver)) != 4 or version_tuple(ver)[3] != 0:
                fail(f"{f.name} has Version={ver!r}; the Store wants a.b.c.0")
            if name != want_name or pub != want_pub:
                fail(f"{f.name} has Identity Name={name!r} Publisher={pub!r}; the Store needs Name={want_name!r}"
                     f" Publisher={want_pub!r} exactly (CI's unsigned sideload MSIX carries an extra OID in the"
                     " Publisher and can never be uploaded; build a Store package with -p:NvStoreBuild=true)")
    return files, versions


SCREENSHOT_ZIP_DIR = "screenshots"  # folder of the new screenshots inside the upload ZIP


def png_size(data, name):
    if len(data) < 33 or data[1:4] != b"PNG" or data[12:16] != b"IHDR":
        fail(f"{name} is not a PNG")
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


def collect_screenshots():
    """Desktop screenshots for the listing: docs/store/screenshots/windows/*.png (SCREENSHOTS_DIR), file name order.
    Partner Center takes up to 10, PNG, 1366x768 or larger (landscape or portrait, up to 3840x2160), at most 50 MB.
    SCREENSHOTS=0 or a missing/empty folder: the listing's screenshots stay as they are."""
    if os.environ.get("SCREENSHOTS", "1") == "0":
        print("(SCREENSHOTS=0: listing screenshots left as they are)")
        return []
    rel = os.environ.get("SCREENSHOTS_DIR", "docs/store/screenshots/windows")
    folder = REPO / rel
    files = sorted(folder.glob("*.png")) if folder.is_dir() else []
    if not files:
        print(f"(no screenshots in {rel}: listing screenshots left as they are)")
        return []
    if len(files) > 10:
        fail(f"{len(files)} Windows screenshots; the Store takes at most 10 desktop screenshots")
    for f in files:
        data = f.read_bytes()
        w, h = png_size(data, f.name)
        lo, hi = min(w, h), max(w, h)
        if lo < 768 or hi < 1366 or hi > 3840 or lo > 2160:
            fail(f"{f.name} is {w}x{h}; desktop screenshots must be 1366x768 or larger, up to 3840x2160 (either orientation)")
        if len(data) > 50 * 1024 * 1024:
            fail(f"{f.name} is larger than 50 MB")
        print(f"  screenshot {f.name}: {w}x{h}, {len(data)} bytes")
    return files


def replace_screenshots(listings, shots):
    """Every listing language: the desktop screenshots (imageType Screenshot) already there are marked PendingDelete and
    the new ones added as PendingUpload, in file order. Other image types (logos, other device families) stay."""
    new_names = {f"{SCREENSHOT_ZIP_DIR}/{f.name}" for f in shots}
    for lang in sorted(listings):
        base = (listings[lang] or {}).setdefault("baseListing", {})
        images, old = [], 0
        for i in base.get("images") or []:
            if i.get("fileName") in new_names:
                continue  # ours, from an earlier attempt on this draft: added again below
            if i.get("imageType") == "Screenshot" and i.get("fileStatus") != "PendingDelete":
                old += 1
                if i.get("fileStatus") == "PendingUpload":
                    continue  # never uploaded: just drop it
                i["fileStatus"] = "PendingDelete"
            images.append(i)
        for f in shots:
            images.append({"fileName": f"{SCREENSHOT_ZIP_DIR}/{f.name}", "fileStatus": "PendingUpload",
                           "imageType": "Screenshot", "description": ""})
        base["images"] = images
        print(f"  listing {lang}: {old} desktop screenshot(s) replaced by {len(shots)}")


LIST_FIELDS = {"features", "keywords"}
TEXT_FIELDS = {"title", "description", "shortDescription", "releaseNotes", "copyrightAndTrademarkInfo", "websiteUrl",
               "supportContact", "privacyPolicy"}
LIMITS = {"description": 10000, "releaseNotes": 1500, "shortDescription": 1000}


def parse_listing(path):
    """'## <lang>' then '### <field>' blocks. List fields use '- item' lines. Lines starting with '<!--' are ignored."""
    out, lang, field, buf = {}, None, None, []

    def flush():
        if lang and field:
            text = "\n".join(buf).strip()
            if field in LIST_FIELDS:
                out[lang][field] = [l[2:].strip() for l in text.splitlines() if l.startswith("- ")]
            else:
                out[lang][field] = text
    for line in pathlib.Path(path).read_text(encoding="utf-8").splitlines():
        m2, m3 = re.match(r"^##\s+([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)\s*$", line), re.match(r"^###\s+(\w+)\s*$", line)
        if m2:
            flush()
            lang, field, buf = m2.group(1).lower(), None, []
            out.setdefault(lang, {})
        elif m3 and lang:
            flush()
            field, buf = m3.group(1), []
            if field not in LIST_FIELDS | TEXT_FIELDS:
                fail(f"{path}: unknown listing field '### {field}' (allowed: {sorted(LIST_FIELDS | TEXT_FIELDS)})")
        elif field and not line.lstrip().startswith("<!--"):
            buf.append(line)
    flush()
    for lang, fields in out.items():
        for k, v in fields.items():
            if k in LIMITS and len(v) > LIMITS[k]:
                fail(f"{path}: {lang}/{k} is {len(v)} chars, the Store allows {LIMITS[k]}")
        if len(fields.get("features", [])) > 20 or any(len(x) > 200 for x in fields.get("features", [])):
            fail(f"{path}: {lang}/features allows at most 20 items of 200 chars")
        if len(fields.get("keywords", [])) > 7:
            fail(f"{path}: {lang}/keywords allows at most 7 items")
    return out


def release_notes():
    """'What's new' text from RELEASE_NOTES_FILE (plain text, made by scripts/store-whats-new.mjs), or None."""
    path = os.environ.get("RELEASE_NOTES_FILE", "").strip()
    if not path:
        return None
    text = pathlib.Path(path).read_text(encoding="utf-8").strip()
    if not text:
        fail(f"{path} is empty")
    if len(text) > LIMITS["releaseNotes"]:
        fail(f"release notes are {len(text)} chars, the Store allows {LIMITS['releaseNotes']}")
    return text


def submission_packages(token, base, ref, pkg_key):
    if not ref:
        return None, []
    sub = get(token, f"{base}/submissions/{ref['id']}")
    mask(sub.get("fileUploadUrl"))
    return sub, [p for p in (sub.get(pkg_key) or []) if p.get("fileStatus") != "PendingDelete"]


def check_versions(new_versions, published, draft):
    newest_old = max((version_tuple(p.get("version")) for p in published), default=())
    lowest_new = min(version_tuple(v) for v in new_versions)
    if newest_old and lowest_new <= newest_old:
        fail(f"package version {'.'.join(map(str, lowest_new))} is not higher than the published"
             f" {'.'.join(map(str, newest_old))}; the Store needs a strictly higher version (build with a higher store_version)")
    in_draft = max((version_tuple(p.get("version")) for p in draft), default=())
    if in_draft and lowest_new < in_draft:
        print(f"::warning::the pending draft holds version {'.'.join(map(str, in_draft))}, higher than the new"
              f" {'.'.join(map(str, lowest_new))}; the new packages still replace it")


def sas_expiry(url):
    """The 'se' (signed expiry) of a blob SAS URL as a UTC timestamp, or None. Only the date is ever printed."""
    se = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query).get("se")
    if not se:
        return None
    try:
        return calendar.timegm(time.strptime(se[0][:19], "%Y-%m-%dT%H:%M:%S"))
    except ValueError:
        return None


def pick_upload_url(token, base, sid, candidates):
    """A draft reused days later can still carry the upload SAS URL it got when it was made, long expired (the blob store
    then answers 403 'Signed expiry time ... must be after signed start time'). Use the first URL, of the update's answer,
    a fresh read and the earlier read, that is still valid for 30 minutes."""
    seen = []
    for url in candidates + [None]:
        if url is None:
            url = get(token, f"{base}/submissions/{sid}").get("fileUploadUrl")
        if not url or url in seen:
            continue
        seen.append(url)
        mask(url)
        exp = sas_expiry(url)
        if exp is None or exp > time.time() + 1800:
            return url
        print(f"  upload URL #{len(seen)} expired at {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime(exp))}; not used")
    if not seen:
        fail("the submission has no fileUploadUrl (not on get, nor after the update)")
    fail(f"every upload URL Partner Center gives for draft {sid} has expired. The draft itself is fine but cannot take"
         " new files: delete it (Partner Center, or the API DELETE of the submission) and run prepare-draft again, which"
         " clones the published submission into a new draft with a fresh upload URL")


def cmd_prepare_draft(token):
    aid = app_id()
    flight_id = os.environ.get("FLIGHT_ID", "").strip()
    reuse = os.environ.get("REUSE_PENDING", "false") == "true"
    remove_old = os.environ.get("REMOVE_OLD_PACKAGES", "false") == "true"
    commit = os.environ.get("COMMIT", "false") == "true"
    folder = os.environ.get("PACKAGES_DIR", "store-packages")
    listing_env = os.environ.get("LISTING_FILE", "").strip()

    print("=== packages ===")
    files, new_versions = collect_packages(folder)
    listing = None
    if listing_env and not flight_id:
        listing_file = REPO / listing_env
        if listing_file.exists():
            listing = parse_listing(listing_file)
            print(f"=== listing text from {listing_env}: languages {sorted(listing)} ===")
        else:
            print(f"(no {listing_env}: listing text is left as it is)")
    notes = None if flight_id else release_notes()
    print("=== screenshots ===")
    shots = [] if flight_id else collect_screenshots()
    if notes:
        print(f"=== What's new: {len(notes)} chars ===\n{notes}\n===")

    app = read_app(token, aid)
    if flight_id:
        base = f"/applications/{aid}/flights/{flight_id}"
        try:
            flight = get(token, base)
        except ApiError as e:
            explain_api_error(e, f"reading flight {flight_id}")
            sys.exit(1)
        pending, published_ref = flight.get("pendingFlightSubmission"), flight.get("lastPublishedFlightSubmission")
        pkg_key, what = "flightPackages", f"flight {flight.get('friendlyName')!r}"
    else:
        base = f"/applications/{aid}"
        pending, published_ref = app.get("pendingApplicationSubmission"), app.get("lastPublishedApplicationSubmission")
        pkg_key, what = "applicationPackages", "app"

    # Checked before anything is created, so a too-low version leaves no stray draft behind.
    _, published = submission_packages(token, base, published_ref, pkg_key)
    if pending and not reuse:
        fail(f"the {what} already has a pending submission {pending.get('id')}. Only one may exist. Submit or delete it"
             " in Partner Center, or re-run with reuse_pending=true to update that draft.")
    sub, in_draft = submission_packages(token, base, pending, pkg_key)
    check_versions(new_versions, published, in_draft)

    if pending:
        if sub.get("status") != "PendingCommit":
            fail(f"pending submission {sub.get('id')} has status {sub.get('status')} (already submitted?); only a"
                 " PendingCommit draft is updated. Wait for it to finish or cancel it in Partner Center.")
        print(f"Reusing draft submission {sub.get('id')} of the {what}")
    else:
        try:
            sub = http("POST", API + f"{base}/submissions", token)
        except ApiError as e:
            explain_api_error(e, f"creating a draft submission for the {what}")
            if e.status in (400, 409) and not flight_id and not published_ref:
                print("  hint: the FIRST submission must be created in the Partner Center website (pricing, availability,"
                      " age rating, properties, listing); the API can only create later ones.")
            sys.exit(1)
        mask(sub.get("fileUploadUrl"))
        print(f"Created submission {sub.get('id')} of the {what} (a clone of the last published one, status"
              f" {sub.get('status')}); it is NOT committed")

    upload_url = sub.get("fileUploadUrl")  # a draft made in the website may not carry it; fetched below if so

    new_names = {f.name for f in files}
    pkgs = []
    for p in sub.get(pkg_key) or []:
        if p.get("fileName") in new_names:
            continue  # ours, from an earlier attempt on this draft: added again below
        if p.get("fileStatus") == "PendingUpload" or not p.get("id"):
            # Left by an earlier prepare-draft that was never committed: the file was never processed, so the entry has
            # no id. Partner Center refuses an existing package without its id ("Existing Package ... should contain
            # Id"), even as PendingDelete, and the new upload ZIP does not hold its file: drop it.
            print(f"  dropping never-uploaded package {p.get('fileName')} ({p.get('fileStatus')}) from the draft")
            continue
        pkgs.append(p)
    if remove_old:
        for p in pkgs:
            p["fileStatus"] = "PendingDelete"
    for f in files:
        pkgs.append({"fileName": f.name, "fileStatus": "PendingUpload", "minimumDirectXVersion": "None",
                     "minimumSystemRam": "None"})
    sub[pkg_key] = pkgs

    current = sub.get("listings") or {}
    if listing:
        for lang, fields in listing.items():
            if lang not in current:
                # the API names the language by its short code (e.g. 'en' for English (United States))
                cand = [k for k in current if k.lower() == lang.lower()] or [k for k in current if k.lower() == lang.split('-')[0].lower()]
                if cand:
                    print(f"  listing language {lang} -> submission language {cand[0]}")
                    lang = cand[0]
            if lang not in current:
                print(f"  ::warning::listing language {lang} is not in the submission; skipped (add the language in Partner Center first)")
                continue
            base_listing = current[lang].setdefault("baseListing", {})
            for k, v in fields.items():
                if base_listing.get(k) != v:
                    base_listing[k] = v
                    print(f"  listing {lang}.{k} updated ({len(v)} {'items' if isinstance(v, list) else 'chars'})")
    if notes:
        if not current:
            print("::warning::the submission has no listing languages; What's new was not set")
        for lang in sorted(current):
            (current[lang] or {}).setdefault("baseListing", {})["releaseNotes"] = notes
            print(f"  listing {lang}.releaseNotes (What's new) set ({len(notes)} chars)")

    if shots:
        if not current:
            print("::warning::the submission has no listing languages; screenshots were not set")
            shots = []
        replace_screenshots(current, shots)

    body = {k: v for k, v in sub.items() if k not in ("id", "fileUploadUrl", "status", "statusDetails")}
    try:
        updated = http("PUT", API + f"{base}/submissions/{sub['id']}", token, body=body)
        mask(updated.get("fileUploadUrl"))
    except ApiError as e:
        explain_api_error(e, f"updating draft submission {sub['id']}")
        sys.exit(1)
    print(f"Draft submission {sub['id']} updated")
    upload_url = pick_upload_url(token, base, sub["id"], [updated.get("fileUploadUrl"), upload_url])

    with tempfile.TemporaryDirectory() as tmp:
        zpath = pathlib.Path(tmp) / "upload.zip"
        with zipfile.ZipFile(zpath, "w", zipfile.ZIP_STORED) as z:  # MSIX files are already compressed
            for f in files:
                z.write(f, f.name)
            for f in shots:
                z.write(f, f"{SCREENSHOT_ZIP_DIR}/{f.name}")
        size = zpath.stat().st_size
        print(f"Uploading {len(files)} package(s){f' and {len(shots)} screenshot(s)' if shots else ''},"
              f" {size / 1e6:.1f} MB, to the submission's blob (URL not printed)")
        try:
            http("PUT", upload_url, raw=zpath.read_bytes(),
                 headers={"x-ms-blob-type": "BlockBlob", "x-ms-version": "2021-08-06", "Content-Type": "application/zip"})
        except ApiError as e:
            print(f"UPLOAD FAILED: HTTP {e.status} from the blob store (SAS URL not printed)\n{e.body[:800]}")
            sys.exit(1)

    final = get(token, f"{base}/submissions/{sub['id']}")
    summarize_submission(final, f"draft of the {what}", pkg_key)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as s:
            s.write(f"### Microsoft Store: submission {sub['id']} ({what})\n"
                    f"Packages: {', '.join(sorted(new_names))} (version {', '.join(sorted(new_versions))}).\n"
                    f"{'Committed for certification.' if commit else 'NOT submitted. After review, submit it with the commit action, NOT with Submit in Partner Center (docs/store/windows-store-updates.md).'}\n")

    if not commit:
        print("\nPREPARE-DRAFT OK. The draft is NOT submitted. Partner Center keeps showing the OLD packages until the API"
              " commits it, so do NOT press Submit there. After review: gh workflow run microsoft-store.yml -f action=commit")
        return
    commit_submission(token, base, sub["id"])
    print("\nPREPARE-DRAFT + COMMIT OK. The submission is in certification; follow it in Partner Center.")


def commit_submission(token, base, sid):
    try:
        http("POST", API + f"{base}/submissions/{sid}/commit", token, allow_commit=True)
    except ApiError as e:
        explain_api_error(e, f"committing submission {sid}")
        sys.exit(1)
    print(f"Submission {sid} committed. Status:")
    status = "CommitStarted"
    for _ in range(45):  # up to 15 minutes: the commit processes the uploaded packages, then PreProcessing starts
        st = get(token, f"{base}/submissions/{sid}/status")
        status = st.get("status")
        print(f"  {status}")
        if status != "CommitStarted":
            for item in (st.get("statusDetails") or {}).get("errors") or []:
                print(f"  error: {item.get('code')}: {item.get('details')}")
            break
        time.sleep(20)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as f:
            f.write(f"Microsoft Store submission {sid}: **{status}**"
                    f"{' (failed: see the errors in the log)' if status == 'CommitFailed' else ''}\n")
    if status == "CommitFailed":
        fail("the commit failed; see the errors above and the submission in Partner Center")
    if status == "CommitStarted":
        print(f"::warning::submission {sid} is still CommitStarted after 15 minutes; follow it in Partner Center")


def cmd_commit(token):
    """Commits the pending draft made by prepare-draft (after Devon's approval), without uploading anything again."""
    aid = app_id()
    flight_id = os.environ.get("FLIGHT_ID", "").strip()
    if flight_id:
        base, pkg_key = f"/applications/{aid}/flights/{flight_id}", "flightPackages"
        try:
            pending = get(token, base).get("pendingFlightSubmission")
        except ApiError as e:
            explain_api_error(e, f"reading flight {flight_id}")
            sys.exit(1)
    else:
        base, pkg_key = f"/applications/{aid}", "applicationPackages"
        pending = read_app(token, aid).get("pendingApplicationSubmission")
    if not pending:
        fail("there is no pending submission to commit; run prepare-draft first")
    sub = get(token, f"{base}/submissions/{pending['id']}")
    summarize_submission(sub, "pending draft to commit", pkg_key)
    if sub.get("status") != "PendingCommit":
        fail(f"submission {sub.get('id')} has status {sub.get('status')}; only a PendingCommit draft can be committed")
    errors = (sub.get("statusDetails") or {}).get("errors") or []
    if errors:
        fail(f"submission {sub.get('id')} has {len(errors)} error(s) (above); fix them before committing")
    if not any(p.get("fileStatus") == "PendingUpload" for p in sub.get(pkg_key) or []):
        print("::warning::the draft has no PendingUpload package: it is committed with the packages it already has")
    commit_submission(token, base, sub["id"])
    print("\nCOMMIT OK. The submission is in certification; follow it in Partner Center.")


def cmd_delete_draft(token):
    """Deletes the app's pending, never-committed draft, and only when SUBMISSION_ID names exactly that draft. Refuses a
    submission that is not PendingCommit, is the last published one, or is not the pending one. App submissions only."""
    aid = app_id()
    sid = os.environ.get("SUBMISSION_ID", "").strip()
    if not re.fullmatch(r"[0-9]+", sid):
        fail("delete-draft needs SUBMISSION_ID: the numeric id of the pending draft to delete (see the status action)")
    if os.environ.get("FLIGHT_ID", "").strip():
        fail("delete-draft only deletes app submissions, not flight submissions")
    app = read_app(token, aid)
    pending, published = app.get("pendingApplicationSubmission"), app.get("lastPublishedApplicationSubmission")
    if published and str(published.get("id")) == sid:
        fail(f"submission {sid} is the last PUBLISHED submission; it is never deleted")
    if not pending or str(pending.get("id")) != sid:
        fail(f"submission {sid} is not the app's pending draft (pending: {pending.get('id') if pending else 'none'})")
    sub = get(token, f"/applications/{aid}/submissions/{sid}")
    summarize_submission(sub, "draft to delete")
    if str(sub.get("id")) != sid:
        fail(f"the API answered with submission {sub.get('id')}, not {sid}; nothing deleted")
    if sub.get("status") != "PendingCommit":
        fail(f"submission {sid} has status {sub.get('status')}; only a never-committed PendingCommit draft is deleted")
    try:
        http("DELETE", API + f"/applications/{aid}/submissions/{sid}", token)
    except ApiError as e:
        explain_api_error(e, f"deleting draft submission {sid}")
        sys.exit(1)
    after = read_app(token, aid).get("pendingApplicationSubmission")
    print(f"\nDraft submission {sid} deleted. Pending submission now: {after.get('id') if after else '(none)'}")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as s:
            s.write(f"### Microsoft Store: draft submission {sid} deleted\n")
    print("DELETE-DRAFT OK")


def main():
    action = (sys.argv[1] if len(sys.argv) > 1 else "status").strip()
    sys.stdout.reconfigure(line_buffering=True)  # CI stdout is a pipe: without this the log's timestamps are wrong
    cmds = {"status": cmd_status, "list-flights": cmd_list_flights, "prepare-draft": cmd_prepare_draft,
            "commit": cmd_commit, "delete-draft": cmd_delete_draft}
    if action not in cmds:
        fail(f"unknown action {action!r}; use one of {sorted(cmds)}")
    print(f"Microsoft Store API: action={action}")
    cmds[action](get_token())


if __name__ == "__main__":
    main()
