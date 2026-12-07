#!/usr/bin/env python3
"""Microsoft Store submission API helper. Runs ONLY in CI (.github/workflows/microsoft-store.yml); stdlib only.

Actions:
  status         read-only: authenticate, read the app, its current/pending submission and its flights.
  list-flights   read-only: the package flights and their submissions.
  prepare-draft  creates (or, with REUSE_PENDING=true, updates) a DRAFT submission: adds the MSIX packages found under
                 PACKAGES_DIR and, for an app submission, listing text from LISTING_FILE. It NEVER commits: there is no code
                 path to the /commit endpoint and http() refuses any URL that ends in /commit. The draft stays in Partner
                 Center until someone reviews and submits it there (or deletes it).

Environment (from GitHub secrets, never printed): MS_STORE_TENANT_ID, MS_STORE_CLIENT_ID, MS_STORE_CLIENT_SECRET,
MS_STORE_APP_ID (Store ID, falls back to 9P4N50QX0D51).
Docs: docs/audit/windows-store-connection.md.
"""
import io
import json
import os
import pathlib
import re
import sys
import tempfile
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


def http(method, url, token=None, body=None, raw=None, headers=None):
    if safe_url(url).rstrip("/").lower().endswith("/commit"):
        fail("refusing to call a /commit endpoint: this script never submits anything for certification")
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

def expected_identity():
    props = (REPO / "apps/windows/Notivelo.Identity.props").read_text(encoding="utf-8")
    name = re.search(r"<NvIdentityName>([^<]+)</NvIdentityName>", props)
    pub = re.search(r"<NvPublisher>([^<]+)</NvPublisher>", props)
    if not (name and pub):
        fail("could not read NvIdentityName/NvPublisher from apps/windows/Notivelo.Identity.props")
    return name.group(1).strip(), pub.group(1).strip()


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
    for f in files:
        if f.name in seen:
            fail(f"two packages share the file name {f.name} ({seen[f.name]} and {f}); the upload ZIP needs unique names")
        seen[f.name] = f
        ids = list(manifest_identities(f.read_bytes()))
        if not ids:
            fail(f"{f.name}: no AppxManifest.xml / AppxBundleManifest.xml Identity found")
        for name, pub, ver, where in ids:
            print(f"  {f.name}: {where} Name={name} Publisher={pub} Version={ver}")
            if name != want_name or pub != want_pub:
                fail(f"{f.name} has Identity Name={name!r} Publisher={pub!r}; the Store needs Name={want_name!r}"
                     f" Publisher={want_pub!r} exactly (CI's unsigned sideload MSIX carries an extra OID in the"
                     " Publisher and can never be uploaded; build a Store package without -p:NvUnsignedSideload=true)")
    return files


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


def cmd_prepare_draft(token):
    aid = app_id()
    flight_id = os.environ.get("FLIGHT_ID", "").strip()
    reuse = os.environ.get("REUSE_PENDING", "false") == "true"
    remove_old = os.environ.get("REMOVE_OLD_PACKAGES", "false") == "true"
    folder = os.environ.get("PACKAGES_DIR", "store-packages")
    listing_file = REPO / os.environ.get("LISTING_FILE", "docs/store/windows-listing.md")

    print("=== packages ===")
    files = collect_packages(folder)
    listing = None
    if not flight_id and listing_file.exists():
        listing = parse_listing(listing_file)
        print(f"=== listing text from {listing_file.relative_to(REPO)}: languages {sorted(listing)} ===")
    elif not flight_id:
        print(f"(no {listing_file.relative_to(REPO)}: listing text is left as it is)")

    app = read_app(token, aid)
    if flight_id:
        base = f"/applications/{aid}/flights/{flight_id}"
        try:
            flight = get(token, base)
        except ApiError as e:
            explain_api_error(e, f"reading flight {flight_id}")
            sys.exit(1)
        pending, pkg_key, what = flight.get("pendingFlightSubmission"), "flightPackages", f"flight {flight.get('friendlyName')!r}"
    else:
        base = f"/applications/{aid}"
        pending, pkg_key, what = app.get("pendingApplicationSubmission"), "applicationPackages", "app"

    if pending:
        if not reuse:
            fail(f"the {what} already has a pending submission {pending.get('id')}. Only one may exist. Review or delete it"
                 " in Partner Center, or re-run with reuse_pending=true to update that draft.")
        sub = get(token, f"{base}/submissions/{pending['id']}")
        mask(sub.get("fileUploadUrl"))
        if sub.get("status") != "PendingCommit":
            fail(f"pending submission {sub.get('id')} has status {sub.get('status')}; only a PendingCommit draft is updated")
        print(f"Reusing draft submission {sub.get('id')} of the {what}")
    else:
        try:
            sub = http("POST", API + f"{base}/submissions", token)
        except ApiError as e:
            explain_api_error(e, f"creating a draft submission for the {what}")
            if e.status in (400, 409) and not flight_id and not app.get("lastPublishedApplicationSubmission"):
                print("  hint: the FIRST submission must be created in the Partner Center website (pricing, availability,"
                      " age rating, properties, listing); the API can only create later ones.")
            sys.exit(1)
        mask(sub.get("fileUploadUrl"))
        print(f"Created draft submission {sub.get('id')} of the {what} (status {sub.get('status')}); it is NOT committed")

    upload_url = sub.get("fileUploadUrl")  # a draft made in the website may not carry it; fetched below if so

    new_names = {f.name for f in files}
    pkgs = [p for p in (sub.get(pkg_key) or []) if p.get("fileName") not in new_names]
    if remove_old:
        for p in pkgs:
            p["fileStatus"] = "PendingDelete"
    for f in files:
        pkgs.append({"fileName": f.name, "fileStatus": "PendingUpload", "minimumDirectXVersion": "None",
                     "minimumSystemRam": "None"})
    sub[pkg_key] = pkgs

    if listing:
        current = sub.get("listings") or {}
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

    body = {k: v for k, v in sub.items() if k not in ("id", "fileUploadUrl", "status", "statusDetails")}
    try:
        updated = http("PUT", API + f"{base}/submissions/{sub['id']}", token, body=body)
        mask(updated.get("fileUploadUrl"))
    except ApiError as e:
        explain_api_error(e, f"updating draft submission {sub['id']}")
        sys.exit(1)
    print(f"Draft submission {sub['id']} updated")
    upload_url = upload_url or updated.get("fileUploadUrl")
    if not upload_url:
        upload_url = get(token, f"{base}/submissions/{sub['id']}").get("fileUploadUrl")
    if not upload_url:
        fail("the submission has no fileUploadUrl (not on get, nor after the update)")

    with tempfile.TemporaryDirectory() as tmp:
        zpath = pathlib.Path(tmp) / "upload.zip"
        with zipfile.ZipFile(zpath, "w", zipfile.ZIP_STORED) as z:  # MSIX files are already compressed
            for f in files:
                z.write(f, f.name)
        size = zpath.stat().st_size
        print(f"Uploading {len(files)} package(s), {size / 1e6:.1f} MB, to the submission's blob (URL not printed)")
        try:
            http("PUT", upload_url, raw=zpath.read_bytes(),
                 headers={"x-ms-blob-type": "BlockBlob", "x-ms-version": "2021-08-06", "Content-Type": "application/zip"})
        except ApiError as e:
            print(f"UPLOAD FAILED: HTTP {e.status} from the blob store (SAS URL not printed)\n{e.body[:800]}")
            sys.exit(1)

    final = get(token, f"{base}/submissions/{sub['id']}")
    summarize_submission(final, f"draft of the {what}", pkg_key)
    print("\nPREPARE-DRAFT OK. The draft is NOT submitted. Open Notivelo in Partner Center to review it; submitting (or"
          " deleting the draft) is a manual step there.")


def main():
    action = (sys.argv[1] if len(sys.argv) > 1 else "status").strip()
    cmds = {"status": cmd_status, "list-flights": cmd_list_flights, "prepare-draft": cmd_prepare_draft}
    if action not in cmds:
        fail(f"unknown action {action!r}; use one of {sorted(cmds)}")
    print(f"Microsoft Store API: action={action}")
    cmds[action](get_token())


if __name__ == "__main__":
    main()
