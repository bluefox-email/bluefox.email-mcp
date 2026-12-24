# bluefox.email MCP server

**What this is:** a small local program that lets an AI agent (Claude Desktop, Claude Code, Codex CLI, or any other
[MCP](https://modelcontextprotocol.io)-compatible client) manage your [bluefox.email](https://bluefox.email)
account directly - creating campaigns, sending emails, managing contacts and subscriber lists, and more - just by
you asking in plain language. No API docs, no writing code, no copy-pasting HTTP requests.

It runs on your own computer (not hosted anywhere), and only talks to `bluefox.email` using your own API key.
It's published on npm as [`@bluefox-email/mcp`](https://www.npmjs.com/package/@bluefox-email/mcp), so your AI agent
can run it with `npx` and you don't need to install anything first.

## Remote (nothing to install)

The same tools are also available at `https://mcp.bluefox.email/mcp`. Add that URL to your AI tool:

- **claude.ai:** Settings › Connectors › Add custom connector, then paste the URL.
- **ChatGPT:** Plugins › Add › Add custom MCP server, paste the URL and choose OAuth.
- **Claude Code:** `claude mcp add --transport http bluefox-email https://mcp.bluefox.email/mcp`

Your AI tool then opens bluefox.email: log in, pick your projects and click Allow. It gets the same access as your
role in each project. Connected tools are listed under Remote MCP connections in each project's AI Agents & MCP settings,
where you can remove them.

Differences from the local server:

- Every tool takes a `project` (name or ID). It is required when more than one project is connected, and every reply
  starts with the project it ran in.
- Options that read or write files on your computer are not offered: `imagePath`, `chamaileonJsonPath` and
  `chamaileonJsonOutputPath`. Use `imageUrl` (public links only) or `imageBase64`, and `chamaileonJson` instead.
- `export_contacts`, `export_domain_dns` and `get_signup_form_embed_html` return the content in the reply instead of
  saving a file.

## What it can do

Once connected, you can just ask your AI agent things like:

- "Create a subscriber list called Newsletter."
- "Set up a welcome email for new subscribers on that list."
- "Create a campaign called Summer Sale, schedule it for tomorrow at 8am."
- "How did my last campaign perform?"
- "Add a new sending domain and check if it's verified yet."

See the full list of what's supported in [Tools](#tools) below.

## Setup

### 1. Install Node.js

You need Node.js 20 or later. Your AI agent downloads and runs the server itself with `npx` (step 3 below), so you
don't install anything else.

### 2. Get your credentials

You need two things from your bluefox.email account:

| What | Where to find it |
|---|---|
| Project ID | In the app: **Project Settings > Integrations** |
| API key | In the app: **Project Settings > API Keys & Domain Whitelist** ("Get your API key") |

### 3. Connect it to your AI agent

Most MCP clients use the same config shape - a `command` to run plus the three env vars from step 2:

```json
{
  "mcpServers": {
    "bluefox-email": {
      "command": "npx",
      "args": ["-y", "@bluefox-email/mcp@latest"],
      "env": {
        "BLUEFOX_BASE_URL": "https://api.bluefox.email",
        "BLUEFOX_PROJECT_ID": "YOUR_PROJECT_ID",
        "BLUEFOX_API_KEY": "YOUR_API_KEY"
      }
    }
  }
}
```

`@latest` makes your agent pick up new versions when it restarts. To stay on one version, pin it instead (for
example `@bluefox-email/mcp@0.2.3`).

**Windows:** `npx` is a `.cmd` shim on Windows, and most MCP clients launch the server without a shell. That fails
silently (`spawn UNKNOWN`). Use this `command`/`args` shape instead and keep everything else the same:

```json
"command": "cmd",
"args": ["/c", "npx", "-y", "@bluefox-email/mcp@latest"],
```

Where that block goes, per client:

| Client | Put it in... |
|---|---|
| **Claude Desktop** | `claude_desktop_config.json` (Settings > Developer > Edit Config), then restart. |
| **Cursor** | `.cursor/mcp.json` in your project (or `~/.cursor/mcp.json` for every project), then reload. |
| **Windsurf** | `~/.codeium/windsurf/mcp_config.json`, then reload. |
| **Cline** (VS Code extension) | Cline's "MCP Servers" panel > Configure MCP Servers - same block. |

**Claude Code** doesn't use a config file - run this in your terminal instead:

```bash
claude mcp add bluefox-email \
  --env BLUEFOX_BASE_URL=https://api.bluefox.email \
  --env BLUEFOX_PROJECT_ID=YOUR_PROJECT_ID \
  --env BLUEFOX_API_KEY=YOUR_API_KEY \
  -- npx -y @bluefox-email/mcp@latest
```

**Windows:** replace the last line with `-- cmd /c npx -y @bluefox-email/mcp@latest` (see the Windows note above).

**Codex CLI** also uses a single command instead of a config file:

```bash
codex mcp add bluefox-email \
  --env BLUEFOX_BASE_URL=https://api.bluefox.email \
  --env BLUEFOX_PROJECT_ID=YOUR_PROJECT_ID \
  --env BLUEFOX_API_KEY=YOUR_API_KEY \
  -- npx -y @bluefox-email/mcp@latest
```

**Windows:** replace the last line with `-- cmd /c npx -y @bluefox-email/mcp@latest` (see the Windows note above).

**ChatGPT (the web/app chat product)**: ChatGPT only connects to servers reachable at a URL, not a local command, so
use the [remote server](#remote-nothing-to-install) instead. This is separate from **Codex CLI** above, which does
support local stdio servers.

Once connected, start a new chat and ask it to do something with your bluefox.email project.

<details>
<summary>Running from a local clone instead (development)</summary>

```bash
git clone https://github.com/bluefox-email/bluefox.email-mcp
cd bluefox.email-mcp
npm install
```

Then point your client at the local entry file:

```json
{
  "mcpServers": {
    "bluefox-email": {
      "command": "node",
      "args": ["/absolute/path/to/bluefox.email-mcp/src/index.js"],
      "env": { "...": "as above" }
    }
  }
}
```

</details>

If the project ID or API key is missing or wrong, the server will fail to start with a clear error message instead
of connecting in a broken state.

## Tools

125 tools, one task each, grouped by area below. You can refer to things by name (a subscriber list, a campaign, a sender identity,
...) - the server looks up the matching id for you, you never need to know or pass raw ids yourself.

### Emails (campaigns, transactional, triggered)

| Tool | What it does |
|---|---|
| `create_campaign` | Create a campaign email, optionally scheduling it. |
| `create_transactional_email` | Create a reusable transactional email. |
| `send_transactional_email` | Send a transactional email to one recipient. |
| `create_triggered_email` | Create a triggered email for a subscriber list. |
| `send_triggered_email` | Send a triggered email to a list (or specific recipients). |
| `update_email` | Update a campaign/transactional/triggered email; also cancels/reschedules a campaign. |
| `get_email` | Look up one email (with stats) or list all of a given type, 30 per page (`limit`/`skip`). |
| `get_email_recipients` | Per-recipient detail for one send - who received/opened/clicked/bounced/unsubscribed, paginated. |
| `list_email_error_log` | Send-processing and delivery errors for a campaign/transactional/triggered email, last 30 days. |
| `delete_email` | Delete a campaign or triggered email. |
| `send_test_email` | Send a one-off test send without affecting real stats. |

### Contacts

| Tool | What it does |
|---|---|
| `create_contact` / `get_contact` / `update_contact` / `delete_contact` | Manage a single contact. |
| `get_contact_activity` | A contact's timeline, newest first: emails sent, opens, clicks, subscription changes, bounces/complaints. |
| `list_contacts` | List contacts, filtered by subscriber list (and status), saved segment, tags, and/or custom field values. |
| `import_contacts` | Bulk-create (or subscribe) many contacts at once from a list of rows. |
| `bulk_delete_contacts` / `bulk_add_contact_tags` / `bulk_remove_contact_tags` / `bulk_suppress_contacts` | Delete, tag, untag, or suppress many contacts by email. |
| `bulk_subscribe_contacts_to_list` / `bulk_unsubscribe_contacts_from_list` | Subscribe or unsubscribe many existing contacts on one list. |
| `find_suppressed_contacts` / `delete_suppressed_contacts` | Find, or delete, contacts already suppressed for bounce, complaint, or validation. Deleting requires `confirm: true`. |
| `export_contacts` | Export every contact on the project to a local CSV file. |
| `resend_verification_email` | Resend the double opt-in confirmation email to a still-unverified list subscriber. |

### Subscriber lists

| Tool | What it does |
|---|---|
| `create_subscriber_list` | Create a subscriber list, optionally with double opt-in. |
| `update_subscriber_list` | Update a list's name/description/privacy/double opt-in. |
| `get_subscriber_list` | Look up one list (with stats) or list all lists. |
| `delete_subscriber_list` | Delete a subscriber list. |
| `list_list_subscribers` | List the contacts subscribed to a list, with each one's per-list status. |
| `get_list_subscriber` | Look up one contact's status on a specific list, by email. |
| `add_list_subscriber` | Subscribe a contact to a list (creating the contact if needed). |
| `update_list_subscriber` | Change a contact's status (unsubscribe/pause/resubscribe) or details on one list. |

### Signup forms

| Tool | What it does |
|---|---|
| `create_signup_form` | Create a signup form (captcha, double opt-in, styling, target lists) that subscribes contacts to one or more lists. |
| `update_signup_form` | Update a signup form's name, target lists, captcha, styling, double opt-in, or field settings. |
| `get_signup_form` | Look up one signup form, or list every form on the project. |
| `delete_signup_form` | Delete a signup form (existing subscriptions from it are kept). |
| `get_signup_form_embed_html` | Generate the form's embeddable HTML and save it to a local file. |

### Project settings and infrastructure

| Tool | What it does |
|---|---|
| `list_segments` / `get_segment` / `create_segment` / `update_segment` / `delete_segment` | Segments (contact-property and engagement conditions). |
| `get_project_settings` / `update_project_settings` | Get/update the project's name, logo, "unengaged contact" definition, auto-remove-on-bounce/complaint behavior, domain whitelist, and the bluefox.email badge (paying accounts can remove it). |
| `get_design_system` / `set_design_system_overrides` / `reset_design_system_overrides` | Get the project's design system, or set/reset style overrides (colors, fonts, button/text/divider styles). |
| `list_sending_domains` / `get_sending_domain` / `add_sending_domain` / `check_sending_domain_dns` / `delete_sending_domain` | Sending domains and their DNS. |
| `list_sender_identities` / `get_sender_identity` / `create_sender_identity` / `set_default_sender_identity` / `delete_sender_identity` | Sender identities (from-addresses). |
| `list_sending_regions` | AWS regions the project can send from. |
| `get_webhook` / `set_webhook` / `delete_webhook` | Get/set/remove the project's webhook. |
| `test_webhook` | Fire a synthetic event at the project's configured webhook URL to confirm it's reachable and signed correctly. |
| `list_contact_fields` / `create_contact_field` / `delete_contact_field` | Custom contact field definitions. |
| `list_contact_tags` / `create_contact_tag` / `rename_contact_tag` / `delete_contact_tag` | Contact tags. |
| `list_suppression_list` / `add_to_suppression_list` / `remove_from_suppression_list` | This project's suppression list. |
| `list_templates` / `get_template` / `create_template` / `update_template` / `delete_template` | List/get/rename/delete templates, or create one by duplicating an existing template's content (metadata only - can't author template content from scratch, see Limitations). |

### Production access and sending limits

| Tool | What it does |
|---|---|
| `apply_for_production_access` | Submit a production access request to move past sandbox limits on bluefox.email's shared infrastructure. |
| `get_production_access_status` | Report production access status, domain verification, current limits/rates, and limit-increase history. |
| `request_limit_increase` | Request a higher monthly sending limit (projects already on production access). |
| `get_sandbox_deliverability` | Today's sandbox send count plus overall bounce/complaint rates. |
| `get_production_deliverability` | Worst bounce/complaint rate over 7/30/90 days, per-domain breakdown, and this month's send count. |
| `export_domain_dns` | Export a domain's required DNS records (DKIM, SPF, DMARC, MX) to a local CSV file. |

### Bring-your-own AWS SES

| Tool | What it does |
|---|---|
| `set_byo_aws_config` | Submit or update the project's own AWS SES credentials (STS role or access key/secret). |
| `get_aws_config` | Read back the currently configured BYO-AWS region, limit, sender identities, and credential hints. |
| `check_aws_credentials` | Validate BYO-AWS credentials directly against SES. |
| `get_cloudformation_link` | Get the CloudFormation quick-create link for the STS role bluefox.email needs. |

A well-behaved agent should ask you for details that matter (like a campaign's preview text) instead of guessing,
and look up your real options (like your actual subscriber lists) instead of asking you for raw ids.

### Automations

| Tool | What it does |
|---|---|
| `list_automations` / `get_automation` / `create_automation` / `rename_automation` / `delete_automation` | Automations themselves. |
| `get_automation_trigger` / `set_automation_trigger` | What makes contacts enter. |
| `get_automation_exit_criteria` / `set_automation_exit_criteria` / `clear_automation_exit_criteria` | What removes contacts part-way through. |
| `add_automation_step` / `update_automation_step` / `delete_automation_step` / `restore_automation_step` | The steps in the sequence. |
| `list_automation_emails` / `get_automation_email` / `update_automation_email` | The email behind each send step. |
| `get_automation_step_counts` / `list_automation_step_contacts` / `exclude_automation_contacts` | Who is at each step right now, and removing them. |
| `get_automation_stats` / `get_automation_email_stats` / `get_automation_email_recipients` | Contacts and email stats for an automation, one of its emails, and who received it. |
| `activate_automation` / `pause_automation` / `resume_automation` / `merge_automation_draft` / `discard_automation_draft` | Going live and handling staged changes (each needs confirmation). |

### Image gallery

| Tool | What it does |
|---|---|
| `list_gallery_folders` / `create_gallery_folder` / `rename_gallery_folder` / `delete_gallery_folder` | Gallery folders. |
| `list_gallery_images` / `upload_gallery_image` / `rename_gallery_image` / `delete_gallery_image` | Gallery images. |

Every tool is labeled for the AI client: `readOnlyHint` for tools that only read, `destructiveHint` for tools that change or remove existing data, and `openWorldHint` for tools that send email or reach outside bluefox.email.

## Limitations

- **No date-range filtering** on list tools - "campaigns from this month" relies on the agent filtering the
  returned list itself, since the API only supports exact-match filters.
- **Visual editor (Chamaileon) content** is uploaded as JSON (`chamaileonJsonPath` / `chamaileonJson`), either
  written by the agent or exported with `chamaileonJsonOutputPath`. An email can't be created straight from a saved
  template - export the template's JSON and upload that instead.
- **API keys** can't be read or changed through this server - manage those from Project Settings in the app. (The
  domain whitelist can be changed, via `update_project_settings`.)
- **Webhook `secretKey`** must match one of the project's existing API keys, which this server can't look up for
  you - get it from Project Settings > API Keys & Domain Whitelist.

## Development

```bash
npm test   # vitest + 100% coverage gate
npm run lint
```

Tests live next to the file they cover (`src/tools/campaigns.js` -> `src/tools/campaigns.test.js`, etc.), matching
the sibling bluefox.email repos. Most test each tool's handler logic directly (mocked HTTP); `src/tools/index.test.js`
spins up a real `McpServer` and `Client` over the SDK's in-memory transport to catch schema-registration issues the
handler tests can't see.
