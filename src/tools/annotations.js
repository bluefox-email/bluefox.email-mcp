const READ = [
  'get_subscriber_list', 'list_contacts', 'get_contact', 'get_contact_activity', 'get_email', 'get_email_recipients', 'list_email_error_log',
  'get_project_settings', 'get_design_system', 'list_sending_domains', 'get_sending_domain', 'list_sender_identities', 'get_sender_identity',
  'list_sending_regions', 'get_webhook', 'list_contact_fields', 'list_contact_tags', 'list_segments', 'get_segment', 'list_suppression_list',
  'list_templates', 'get_template', 'list_list_subscribers', 'get_list_subscriber', 'get_signup_form', 'get_signup_form_embed_html',
  'get_production_access_status', 'find_suppressed_contacts', 'export_contacts', 'get_aws_config', 'check_aws_credentials',
  'get_cloudformation_link', 'get_sandbox_deliverability', 'get_production_deliverability', 'export_domain_dns', 'list_automations',
  'get_automation', 'get_automation_trigger', 'get_automation_exit_criteria', 'list_automation_emails', 'get_automation_email',
  'get_automation_step_counts', 'list_automation_step_contacts', 'get_automation_stats', 'get_automation_email_stats',
  'get_automation_email_recipients', 'list_gallery_folders', 'list_gallery_images'
]

const WRITE = [
  'create_campaign', 'create_subscriber_list', 'create_transactional_email', 'send_transactional_email', 'create_triggered_email',
  'send_triggered_email', 'create_contact', 'send_test_email', 'add_sending_domain', 'check_sending_domain_dns', 'create_sender_identity',
  'create_contact_field', 'create_contact_tag', 'create_segment', 'add_to_suppression_list', 'create_template', 'create_signup_form',
  'apply_for_production_access', 'request_limit_increase', 'bulk_add_contact_tags', 'bulk_suppress_contacts', 'bulk_subscribe_contacts_to_list',
  'resend_verification_email', 'test_webhook', 'create_automation', 'add_automation_step', 'restore_automation_step', 'activate_automation',
  'pause_automation', 'resume_automation', 'create_gallery_folder', 'upload_gallery_image'
]

const DESTRUCTIVE = [
  'update_subscriber_list', 'delete_subscriber_list', 'update_contact', 'delete_contact', 'update_email', 'delete_email', 'update_project_settings',
  'set_design_system_overrides', 'reset_design_system_overrides', 'delete_sending_domain', 'set_default_sender_identity', 'delete_sender_identity',
  'set_webhook', 'delete_webhook', 'delete_contact_field', 'rename_contact_tag', 'delete_contact_tag', 'update_segment', 'delete_segment',
  'remove_from_suppression_list', 'update_template', 'delete_template', 'add_list_subscriber', 'update_list_subscriber', 'update_signup_form',
  'delete_signup_form', 'import_contacts', 'bulk_delete_contacts', 'bulk_remove_contact_tags', 'bulk_unsubscribe_contacts_from_list',
  'delete_suppressed_contacts', 'set_byo_aws_config', 'rename_automation', 'delete_automation', 'set_automation_trigger',
  'set_automation_exit_criteria', 'clear_automation_exit_criteria', 'update_automation_step', 'delete_automation_step', 'update_automation_email',
  'exclude_automation_contacts', 'merge_automation_draft', 'discard_automation_draft', 'rename_gallery_folder', 'delete_gallery_folder',
  'rename_gallery_image', 'delete_gallery_image'
]

// Reach outside bluefox.email: send email to people, call the user's URLs, fetch from the web, or check AWS.
const OPEN_WORLD = [
  'create_campaign', 'update_email', 'send_transactional_email', 'send_triggered_email', 'send_test_email', 'resend_verification_email',
  'test_webhook', 'set_webhook', 'check_aws_credentials', 'activate_automation', 'resume_automation', 'merge_automation_draft',
  'upload_gallery_image'
]

// Save a file on this machine when run locally; the hosted server returns the content instead.
const LOCAL_FILE_WRITERS = ['export_contacts', 'export_domain_dns', 'get_signup_form_embed_html']

const KINDS = Object.fromEntries([
  ...READ.map(name => [name, { readOnlyHint: true, destructiveHint: false, idempotentHint: true }]),
  ...WRITE.map(name => [name, { readOnlyHint: false, destructiveHint: false, idempotentHint: false }]),
  ...DESTRUCTIVE.map(name => [name, { readOnlyHint: false, destructiveHint: true, idempotentHint: true }])
])

export const ANNOTATED_TOOLS = Object.keys(KINDS)

export function toolAnnotations (name, { hosted = false } = {}) {
  const kind = KINDS[name]
  if (!kind) {
    throw new Error(`No annotations for tool "${name}"`)
  }
  const localWrite = !hosted && LOCAL_FILE_WRITERS.includes(name) ? { readOnlyHint: false, destructiveHint: false, idempotentHint: false } : {}
  return { ...kind, ...localWrite, openWorldHint: OPEN_WORLD.includes(name) }
}
