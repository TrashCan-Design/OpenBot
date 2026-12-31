# Approving a destination

Main reads profiles from `/etc/openbot/agy-actions.d`. Install a separate profile for each bot, account, destination and operation. The directory and files must belong to root. Give the Main service group read access, use 0750 on the directory and executable files and 0640 on JSON and tokens. Keep the directory outside shared workspaces. Limit each service credential to the exact intended target. Replace example values locally. Never put secrets in chat.

Review the actual profile bytes. A profile named `apply.json` has revision `sha256sum /etc/openbot/agy-actions.d/apply.json` (first column only). The owner can then use `@AGY+act(application,apply,REVISION) Review and submit this application.` in a direct, full-access request. The [authorization rules](README.md#authorize-one-external-action) also apply to scheduled work. A profile grants no rights to another kind or target. Editing any approved material requires a new revision. Main sends no provider tokens to Second. A model cannot supply replacement program arguments, browser inputs or request bodies.

Main records the attempt before dispatch and records the final preflight before the operation. A timeout, redirect, missing proof or ambiguous result leaves the task for review. Recovery checks the outcome without submitting again. Check the destination before releasing any hold.

## Dynamic shared browser

For interactive work, describe the goal and intended destination in chat. The bot can inspect the current controls in its signed-in profile, adapt to new pages and use a fresh window image when a visual decision requires one. Sign in or solve a challenge yourself on the shared desktop.

For unattended AGY actions, approve a destination and the allowed data once per revision. Main matches the live controls, checks the visible account and target, reads back each value and uses independent receipt verification. This path needs no recorded screenshot, coordinates or extra model turn per field.

```json
{
  "kind": "application",
  "botId": "2d21abe3-270a-4e9f-bf98-e9792b26460b",
  "targetId": "Opening 142",
  "accountId": "candidate@example.org",
  "precondition": "Reviewed answers and destination",
  "adapter": {
    "type": "live-browser",
    "service": "job",
    "alias": "work-vps",
    "container": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "profile": "work",
    "url": "https://employer.example/jobs/142",
    "pages": ["https://employer.example/jobs/142/review", "https://employer.example/jobs/142/receipt"],
    "fields": [{"purpose": "name", "value": "Sam Example"}],
    "advance": ["Next", "Review application"],
    "submit": ["Apply", "Submit application"],
    "confirmation": ["Application received for opening 142"]
  }
}
```

Use `job` for applications and `email`, `linkedin`, `whatsapp` or `web` for messages. Each account and destination has its own profile. Use exact HTTPS pages on the same origin and distinctive visible account and target text. Use a field purpose such as `name`, `firstName`, `lastName`, `email`, `phone`, `city`, `website`, `coverLetter`, `recipient`, `subject` or `message`. For other fields, supply a list of exact alternatives in `labels` in place of `purpose`. Only include intermediate controls that are safe before submission. Specify a new, distinctive receipt that will remain visible when Main checks again. A missing receipt, an ambiguous control, a challenge, a changed value or an inaccessible page stops automatic completion. Check the site before starting a new attempt.

An optional `uploads` array accepts entries with `labels`, `name` and lowercase `sha256`. Place the reviewed file in the desktop container's `/home/cua/OpenBot-uploads` directory, owned by cua with mode 0700. Use regular files owned by cua, at most 16 MiB, without links or group or world write permission. Review the file and destination before granting access. The picker must belong to the same browser window. Keep the desktop under exclusive control during submission.

## Fixed shared browser

Sign in to the intended non-guest bot profile on the shared VPS. Prepare the actual site in that profile. For email, LinkedIn and WhatsApp Web, check the sender, recipient, draft and attachments. For an application check the employer, position, answers, selected documents and consent boxes. Stop for login, MFA, CAPTCHA or a changed form. Use a private computer-control observation to obtain the CUA window image bytes for each reviewed step. Pin the SHA-256 of the decoded image bytes, including the visible address and intended account. A screenshot with a changing clock, animation or other difference will fail the match.

```json
{
  "kind": "application",
  "botId": "2d21abe3-270a-4e9f-bf98-e9792b26460b",
  "targetId": "employer.example/openings/142",
  "accountId": "candidate@example.org",
  "precondition": "Reviewed application and selected resume",
  "adapter": {
    "type": "browser",
    "service": "job",
    "url": "https://employer.example/openings/142",
    "alias": "work-vps",
    "container": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "profile": "work",
    "steps": [{
      "title": "Review application",
      "image": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "input": { "x": 500, "y": 440 }
    }],
    "confirmationTitle": "Application received",
    "confirmation": { "line": "Application received for opening 142" }
  }
}
```

Use the saved profile ID or `default` for a bot without a profile override. The URL identifies the reviewed site. OpenBot reuses the prepared window and does not navigate to this URL or inspect the DOM. The destination check depends on the approved window image and foreground title. Include the correct address bar in the image. Each of up to 24 steps can click a reviewed point or type fixed text into an already focused field with `{"text":"reviewed answer"}`. End with the reviewed submit or send click. Confirmation requires a fresh changed image and an exact, previously absent line from CUA, or an exact confirmation image digest in place of the line object. Use a distinctive outcome specific to that application or message. When a site exposes no reliable confirmation, review its actual history.

For a message, set kind to `message` and service to `email`, `linkedin` or `whatsapp`. Use your webmail URL, `www.linkedin.com` or `web.whatsapp.com` respectively. Keep separate permissions for different recipients and accounts.

## Application API

Use an employer-authorized JSON endpoint that accepts a client reference and offers a lookup by that reference. Use the same outer fields as above with the portal’s exact position ID as `targetId` and applicant ID as `accountId`. Store its bearer token in `apply.token`. For API-key authentication add `"header": "X-API-Key"`. An example adapter follows.

```json
{
  "type": "application-api",
  "submit": "https://ats.example/apply",
  "status": "https://ats.example/by-reference/",
  "fields": { "account": "candidate", "position": "opening", "reference": "external_id" },
  "payload": { "resume_id": 17, "cover_letter": "Reviewed letter" },
  "receipt": {
    "position": "data.role", "reference": "data.external_id", "account": "data.applicant",
    "id": "data.id", "state": "data.state", "submitted": "submitted"
  }
}
```

OpenBot adds the approved IDs and unique job reference, sends one POST and reads the status URL with the reference appended. Only a match on all three values, submitted state and a receipt ID confirms the application. Use the browser or an administrator-installed integration for other protocols.

## GitHub and deployments

Use the exact `owner/repo` as target and the authenticated login as account. Install a narrowly scoped token as `PROFILE.token`. Use one profile per operation. The outer kind must equal the operation kind. For a workflow deployment use this adapter.

```json
{
  "type": "github",
  "operation": {
    "kind": "deploy", "branch": "main", "head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "workflow": "release.yml", "inputs": { "environment": "staging" }
  }
}
```

Configure [workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event) with string inputs `openbot_job` and `openbot_sha`, and `run-name: OpenBot ${{ inputs.openbot_job }}`. Require `github.sha == inputs.openbot_sha` in the deployment job, check out that exact revision and retain environment approvals. A completed successful run must match the repository, workflow, branch, event, commit and job reference. A queued workflow stays unverified until a later result check. The same adapter accepts a separate `build` profile.

| Operation | Required fields besides kind |
| --- | --- |
| repository | `private` for creation under the authenticated account |
| commit | `branch`, `head`, `path`, `previousBlob`, `text`, `message` for a reviewed replacement |
| push | `branch`, `head`, `commit` for a non-forced update to a commit already on GitHub |
| pull_request | `branch`, `head`, `base`, `baseHead`, `title`, `body` within one repository |
| merge | `branch`, `head`, `base`, `baseHead`, `number` for an open pull request |

Keep branch protections enabled. Preflight checks cannot lock a remote branch against concurrent writers. See GitHub’s [contents](https://docs.github.com/en/rest/repos/contents), [refs](https://docs.github.com/en/rest/git/refs) and [pull request](https://docs.github.com/en/rest/pulls/pulls) contracts.

## Approved host program

For a local host deployment choose kind `deploy`, or use a separate `command`, `build`, `install` or `edit` grant. The exact executor hostname and decimal service UID must match the outer target and account. Install the fixed executable as `PROFILE.program` and pin its SHA-256. The built-in runner is local to Main. Other hosts can use the restricted jobs API below.

```json
{
  "type": "command", "host": "main", "uid": 1001,
  "program": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "args": ["staging"], "cwd": "/srv/release", "resultDir": "/var/lib/openbot/receipts",
  "resultSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

The program receives a minimal PATH, `OPENBOT_JOB` and `OPENBOT_RESULT`. Place the independently checkable output file at that new path with mode 0600, under a private result directory. The verifier checks ownership, file type, links, permissions and content digest. The 15-second command limit suits bounded operations. Use an external job service for asynchronous deployments.

### Remote host with a jobs API

Use a separate token and grant for each remote host and program. A host service must authenticate the token, require the exact target, account, precondition, program ID and executable digest, and deduplicate the job ID. A sample adapter follows.

```json
{
  "type": "host-api", "jobs": "https://build.example/approved-jobs/",
  "program": "publish-staging", "args": ["staging"],
  "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "resultSha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
}
```

The POST body carries `kind`, `targetId`, `accountId`, `precondition`, `jobId`, `revision`, `program`, `sha256` and `args`. GET the same prefix plus job ID to verify. The response must match the first eight fields, return `state` equal to `completed`, numeric `exitCode` zero and the approved `resultSha256`. This supports long-running jobs with a durable status endpoint.

## Deployment webhook

Use kind `deploy` and a distinct profile and token. An adapter such as `{"type":"webhook","submit":"https://deploy.example/start","status":"https://deploy.example/jobs/","payload":{"environment":"staging"}}` sends a JSON POST containing the fixed payload and the fields `kind`, `accountId`, `targetId`, `precondition`, `revision` and `jobId`. Enforce the account, precondition and target in the service. Deduplicate on the Idempotency-Key, which equals the job ID. The independent same-origin GET at the status prefix plus job ID must return those six fields and `state` equal to `confirmed` with a unique `receiptId`. A successful POST alone leaves the result unverified.
