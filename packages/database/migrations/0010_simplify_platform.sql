UPDATE settings SET value = value - 'budgetUsd' - 'requireApproval' - 'siem' - 'instanceName' WHERE id = 'platform';
--> statement-breakpoint
DELETE FROM settings WHERE id IN ('siem-health', 'siem-cursor');
