# Connect Tandemly to your other tools

Workspace owners and admins can manage connections from **Workspace settings → Integrations**. Each integration is authorized by the service it connects to; Tandemly does not need your third-party account password.

## Slack notifications

Choose **Slack → Connect**, select the Slack workspace, and approve the requested access. Pick which Tandemly projects should post notifications and choose a channel for each project. Slack receives new-task assignments, due-date reminders, and project status updates. Tandemly does not import your Slack message history.

If the destination channel is missing, confirm that the Tandemly app is allowed in that Slack workspace and that you have permission to add apps to the channel. Disconnecting Slack stops future notifications but does not remove existing Slack messages.

## Google Drive links

Choose **Google Drive → Connect** and authorize access to select files and create links from Tandemly. Tandemly stores the file reference and sharing URL; it does not copy the full contents of your Drive. The people who can open a linked file are still controlled by its Google Drive sharing settings.

If a teammate sees an access-denied message, ask the file owner to share the file with that teammate in Drive. Reconnecting the integration does not override Drive permissions.

## Zapier

Use the Tandemly app in Zapier to trigger a workflow when a project is created or a task changes status. Sign in to Zapier, choose Tandemly, and grant access to the workspace you want to automate. Review each Zap’s fields before turning it on; a Zap only runs for the events and data you select.

## Troubleshooting and access

If an integration stops working, open its card in **Integrations** and choose **Reconnect**. If the authorization was revoked at the provider, an owner or admin may need to approve it again. Removing a Tandemly member does not automatically revoke connections they authorized; an owner can review and disconnect them from the integration card.

Never paste OAuth tokens, API keys, or recovery codes into a support ticket. Contact **support@tandemly.example** with the integration name, workspace, and approximate time of the issue.
