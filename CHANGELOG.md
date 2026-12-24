# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Tool names and input schemas are the public API: removing/renaming a tool or param,
or making a param required, is a breaking change.

## [1.0.1] - 2026-12-24

### Changed
- `exclude_automation_contacts` takes at most 1000 `emails` per call, matching the API limit.

## [1.0.0] - 2026-12-22

### Changed (breaking)
- Every tool now does one task, so AI clients can tell reading from changing data. The tools that combined several actions are replaced (their `action`/`resource` param is gone):
  - `manage_project_settings` → `get_project_settings`, `update_project_settings`
  - `manage_design_system` → `get_design_system`, `set_design_system_overrides`, `reset_design_system_overrides`
  - `manage_sending_setup` → `list_sending_domains`, `get_sending_domain`, `add_sending_domain`, `check_sending_domain_dns`, `delete_sending_domain`, `list_sender_identities`, `get_sender_identity`, `create_sender_identity`, `set_default_sender_identity`, `delete_sender_identity`, `list_sending_regions`
  - `manage_webhook` → `get_webhook`, `set_webhook`, `delete_webhook`
  - `manage_contact_fields_and_tags` → `list_contact_fields`, `create_contact_field`, `delete_contact_field`, `list_contact_tags`, `create_contact_tag`, `rename_contact_tag`, `delete_contact_tag`
  - `manage_segment` → `list_segments`, `get_segment`, `create_segment`, `update_segment`, `delete_segment`
  - `manage_suppression_list` → `list_suppression_list`, `add_to_suppression_list`, `remove_from_suppression_list`
  - `manage_templates` → `list_templates`, `get_template`, `create_template`, `update_template`, `delete_template`
  - `bulk_update_contacts` → `bulk_delete_contacts`, `bulk_add_contact_tags`, `bulk_remove_contact_tags`, `bulk_suppress_contacts`, `bulk_subscribe_contacts_to_list`, `bulk_unsubscribe_contacts_from_list`
  - `clean_contacts` → `find_suppressed_contacts`, `delete_suppressed_contacts`
  - `manage_automation` → `list_automations`, `get_automation`, `create_automation`, `rename_automation`, `delete_automation`
  - `manage_automation_trigger` → `get_automation_trigger`, `set_automation_trigger`
  - `manage_automation_exit_criteria` → `get_automation_exit_criteria`, `set_automation_exit_criteria`, `clear_automation_exit_criteria`
  - `manage_automation_node` → `add_automation_step`, `update_automation_step`, `delete_automation_step`, `restore_automation_step`
  - `manage_automation_email_content` → `list_automation_emails`, `get_automation_email`, `update_automation_email`
  - `manage_automation_running_contacts` → `get_automation_step_counts`, `list_automation_step_contacts`, `exclude_automation_contacts`
  - `manage_gallery` → `list_gallery_folders`, `list_gallery_images`, `create_gallery_folder`, `rename_gallery_folder`, `delete_gallery_folder`, `upload_gallery_image`, `rename_gallery_image`, `delete_gallery_image`
  - `get_automation_stats` (its `action` param) → `get_automation_stats`, `get_automation_email_stats`, `get_automation_email_recipients`
- The main inputs of the new tools are marked required in their schemas (e.g. `region` of `create_sender_identity`, `tagValue` of `rename_contact_tag`), so a call without them is rejected before it runs.
- `delete_suppressed_contacts` requires `confirm: true`. Without it, it only lists the contacts it would delete.
- `bulk_subscribe_contacts_to_list` needs `triggerAutomations` (true/false) and asks the user first, like `import_contacts`.

### Added
- Every tool has safety labels (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`). Export tools are read-only on the remote server, where they return the content instead of saving a file.
- Clearer titles for the automation lifecycle tools (e.g. "Pause automation").
- `get_contact_activity`: a contact's timeline in the project, newest first (emails sent, opens, clicks with the link, subscription changes, bounces/complaints), paged with `before`.
- `exclude_automation_contacts` removes contacts (by `emails`) from an automation by stopping their running/waiting runs. Requires `confirm: true`, otherwise it only previews.
- `update_project_settings`: `removeBadge` turns the "Powered by bluefox.email" badge off (paying accounts only) or back on, and `get_project_settings` shows whether it is shown.

### Changed
- `get_email` list mode takes `limit`/`skip`, says how many of the total it shows and how to get the next page, instead of stopping at the first 30 emails.
- Automation triggers show the subscriber list's name next to its id.
- `get_automation_stats` says its completed count includes contacts removed with `exclude_automation_contacts`.
- The merge tag guidance now lists every helper, including `FORMAT_DATE`, `FORMAT_PRICE` and `GT`/`GTE`/`LT`/`LTE`/`NEQ`.
- Email and automation stats show how many sends SES Auto Validation skipped; `get_email_recipients`/`get_automation_email_recipients` can filter by `validationFailed`.
- `find_suppressed_contacts`/`delete_suppressed_contacts` accept reason `validation`.
- `import_contacts` works like the app's CSV import: each row can have a `status` in the same words the app understands (e.g. `subscribed`, `pending`, `unsubscribed`, `cleaned`, `bounce`, `complaint`), and the top-level `status` (ignored before) is the default for rows without one. Bounce/complaint contacts are added as unsubscribed and suppressed in the project; contacts already on the list get the new status, but are never set back to active. Importing to a list now needs `triggerAutomations` (true/false): the tool asks the user first instead of always starting the list's automations.
- `send_triggered_email` says that suppressed or disposable recipients are skipped instead of failing the whole send.

### Fixed
- Time-based automation triggers take `dayOf` as numbers, like the app (weekly: weekdays with 0 = Sunday; monthly: day of the month). Text such as "monday" was saved as-is and the automation never ran.
- `find_suppressed_contacts`/`delete_suppressed_contacts` page through the whole suppression list instead of stopping after the first 10 entries, and include entries added by a contact import ("bounce (imported)", "complaint (imported)").
- `delete_suppressed_contacts` counts only contacts it actually deleted and says how many suppressed emails had no contact. Before, it reported "Deleted 12/12" even when none of them were contacts.
- `set_automation_trigger` marks `type` as required.
- The `leaveSegment` exit-criteria description said it removes the contact from the segment; it actually makes them exit when they leave the segment.

## [0.5.3] - 2026-12-10

### Added
- Listed in the official MCP Registry as `email.bluefox/mcp-server` (`server.json`), with the remote server and this npm package. `package.json` has the matching `mcpName`, and every npm release now also publishes the listing from CI.

## [0.5.2] - 2026-12-03

### Added
- `manage_webhook`: `validation` event flag, sent when SES Auto Validation skips a send to a low-confidence address. These are not counted as bounces. `test_webhook` accepts type `validation`.

## [0.5.1] - 2026-12-02

### Changed
- Segment conditions (`manage_segment`, `list_contacts`, project unengaged segment): the `property` and `value` descriptions now say that tag operators use property `"tags"` with the tag name as value, and that `value` is required for contact-property operators other than `any`, `is-empty`, `is-not-empty`, `is-true` and `is-false`. The API now rejects conditions that are missing these.

## [0.5.0] - 2026-11-22

### Added
- Hosted mode (`npm run start:http`, `src/http.js`): the same tools over Streamable HTTP at `/mcp`, for remote connectors in claude.ai, ChatGPT, Claude Code and Cursor. Users connect with OAuth: they log in to the bluefox.email app, pick one or more projects and click Allow. The API creates a remote MCP connection on each project and returns one `mcp` token that works only on the public project routes and follows the user's current role (client viewers can only read, client editors can't change project settings). Every tool takes a `project` (name or ID), required when more than one project is connected, and every reply starts with `Project: "<name>" (<id>)`. Removing the connection from a project (API keys settings in the app) disconnects that project.

- `get_email`, `manage_templates` (get), `manage_automation_email_content` (get): `includeChamaileonJson` returns the visual editor JSON in the reply, so hosted mode can read it too.

### Changed
- In hosted mode, `imagePath`, `chamaileonJsonPath` and `chamaileonJsonOutputPath` are not offered (use `imageBase64`/`imageUrl` and `chamaileonJson`), and `export_contacts`, `export_domain_dns` and `get_signup_form_embed_html` return the content in the reply instead of saving a file. The local (stdio) server is unchanged.
- In hosted mode, `manage_gallery` `upload_image` fetches `imageUrl` only from public addresses (private, loopback and link-local addresses are refused, also after a redirect), up to 20 MB.
- `set_byo_aws_config` checks the given credentials, region, limit and sender identities against SES first and saves nothing if the check fails.
- `set_byo_aws_config`: the description explains the setup order (verify in SES, create credentials, save, activate) and the rules for later changes: a sender identity is needed for every save, identities must be verified in the new region, `senderIdentities` replaces the whole list, and region and limit can't be cleared.
- `bulk_update_contacts` `subscribe_to_list` only subscribes existing contacts. An email with no contact is reported as failed instead of being created.

### Fixed
- `manage_automation_exit_criteria` and `manage_automation_node`: `has-tag`/`does-not-have-tag` now send `property: "tags"`, so the condition can match.
- `send_triggered_email`: the reply and the `recipients` description say that only active subscribers on the email's list receive it. Other addresses are skipped. Before, the reply said the email was sent to every given address.
- `get_aws_config` shows each sender identity's id, and `set_byo_aws_config` `senderIdentities` takes an optional `_id` to keep an existing identity. Before, updating identities on a project that already had some failed.
- Hosted mode: `upload_image` with `imageUrl` refused every public IPv4 address as private. Public links work now.
- `get_email`: with `includeChamaileonJson` (or `chamaileonJsonOutputPath`), the reply no longer tells the agent to pass `includeChamaileonJson`.
- Hosted mode: tool descriptions and error messages no longer point to `chamaileonJsonPath` or a local image path, which hosted mode doesn't offer. Instead they tell the agent to ask the user to attach the Chamaileon JSON or image file in the chat and pass its contents as `chamaileonJson` or `imageBase64`.
- Hosted mode: the `export_contacts`, `export_domain_dns` and `get_signup_form_embed_html` descriptions no longer mention a local file.
- `get_aws_config` / `check_aws_credentials`: on a project not using BYO-AWS, the reply no longer says the config is empty when a region or limit is set.

## [0.4.0] - 2026-11-05

### Added
- `create_campaign`, `create_transactional_email`, `create_triggered_email`, `update_email`, `manage_automation_email_content` (update): `chamaileonJsonPath` (a local file) or `chamaileonJson` (inline) to upload a Chamaileon visual editor JSON instead of an html/text `body`. The email opens in the app's drag-and-drop editor. On updates this switches an html/text email back to the visual editor.
- `manage_templates`: `create` can upload a Chamaileon JSON instead of copying a source template, and `update` can replace a template's visual content with one.
- An uploaded Chamaileon JSON can be short and hand-written: any eid and style/attrs key an element leaves out gets the editor's default. The `chamaileonJson` description shows agents the format, covering every Chamaileon element: text, typed-text, button, image, dynamic-image, video, divider, social (17 networks, icon path filled in), code, box, columns, loop, conditional and the block-level loop and conditional.
- `create_campaign`, `create_triggered_email`, `update_email`, `manage_automation_email_content`: warn when an uploaded Chamaileon design has no `{{unsubscribeLink}}`. Transactional emails are not checked.
- Double quotes inside merge tags in an uploaded Chamaileon JSON are changed to single quotes, because double quotes break the generated `src` and `href` attributes.
- `get_email`, `manage_templates` (get), `manage_automation_email_content` (get): `chamaileonJsonOutputPath` saves the visual editor JSON to a file, to edit it and upload it again.

### Changed
- `body` on `create_campaign`, `create_transactional_email` and `create_triggered_email` is now optional. It is still required unless a Chamaileon JSON is given.

## [0.3.0] - 2026-11-01

### Added
- Segment conditions (`manage_segment`, `list_contacts`, project unengaged segment): two future date operators, `date-in-next` (date within the next N days) and `date-more-than-ahead` (date more than N days from now), for date fields like renewal or trial end dates.

## [0.2.4] - 2026-10-21

### Added
- `create_campaign`, `create_transactional_email`, `create_triggered_email`, `update_email`, `manage_automation_email_content` (update) and `manage_automation_node` (send-email update): `trackOpens` / `trackClicks` turn open and click tracking on or off per email (both on by default).
- `get_email` and `manage_automation_email_content` (get) show "Open tracking: on/off" and "Click tracking: on/off".

## [0.2.3] - 2026-10-20

### Fixed
- `npx @bluefox-email/mcp` exited silently on Windows: the command is renamed from `bluefox.email-mcp` to `bluefox-email-mcp`, because Windows `cmd` can't run a command name with a dot in it. If you installed it with `npm link` and use `bluefox.email-mcp` as your MCP `command`, switch to the `npx` setup in the README.

## [0.2.2] - 2026-10-15

### Changed
- `add_list_subscriber`: on a list with double opt-in, `status: "active"` no longer skips the verification email (the API now always sends it to new, unverified, or unsubscribed contacts). The result says when a verification email was sent instead of reporting an undefined subscriber.
- `import_contacts` with a list: uses the new bulk import endpoint (batches of 1000) instead of subscribing one row at a time. Like the app's CSV import, it adds contacts as active without double opt-in, and contacts already on the list keep their status. `status` is now ignored.
- `bulk_update_contacts` with `subscribe_to_list`: uses the bulk import endpoint, like the app's bulk "assign to list". Contacts not yet on the list are added as active without double opt-in; contacts already on the list keep their status. The result reports how many were already on the list.
- `update_contact`, `add_list_subscriber`, `update_list_subscriber`: descriptions steer contact data changes to `update_contact` and keep the list tools for subscription changes.
- `add_list_subscriber`, `update_list_subscriber`, `import_contacts`, `resend_verification_email`: descriptions warn the agent that each call can send another verification email on a double opt-in list, not to retry to force a status change, and to prefer `import_contacts` for contacts who already agreed.
- `update_list_subscriber`: on a list with double opt-in, setting an unverified or unsubscribed contact to `active` sends the verification email instead, and the result says so. Paused contacts are still reactivated directly.

## [0.2.1] - 2026-10-06

### Added
- `create_campaign` and `update_email`: `webVersionEnabled` turns a campaign's public web version on or off (off by default); `get_email` shows "Web version: on/off" for campaigns.

### Changed
- `create_campaign` and `update_email`: the `body` description documents the `{{webVersionLink}}` merge tag (public, non-personalized "view in browser" link, campaigns only, works once the web version is enabled and the campaign is sent or archived, always shows the latest version of the campaign).

## [0.2.0] - 2026-10-02

### Added
- `get_email`: `interval` (hourly/daily/weekly/monthly) + `metric` + `timeZone` for a per-period breakdown, the same data and range limits as the app's stats chart, including subscribe/unsubscribe/resubscribe/pause/unpause counts; `from`/`to` to limit the stats to a date range.
- `get_automation_stats`: the same `interval`/`metric`/`timeZone` breakdown for the `email` action.

## [0.1.0] - 2026-09-29

First versioned release. Changes before this version are not tracked here.

### Added
- `list_contacts`: list and filter contacts by subscriber list, saved segment (name or id), tags and contact fields.

[0.4.0]: https://github.com/bluefox-email/bluefox.email-mcp/releases/tag/v0.4.0
[0.3.0]: https://github.com/bluefox-email/bluefox.email-mcp/releases/tag/v0.3.0
[0.2.3]: https://github.com/bluefox-email/bluefox.email-mcp/releases/tag/v0.2.3
[0.2.2]: https://github.com/bluefox-email/bluefox.email-mcp/releases/tag/v0.2.2
[0.2.1]: https://github.com/bluefox-email/bluefox.email-mcp/releases/tag/v0.2.1
[0.2.0]: https://github.com/bluefox-email/bluefox.email-mcp/releases/tag/v0.2.0
[0.1.0]: https://github.com/bluefox-email/bluefox.email-mcp/releases/tag/v0.1.0
