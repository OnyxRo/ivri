# Google Calendar and Tasks

Lets the assistant read and change calendar events and tasks. Google needs the user's own app key, about five minutes, and the user does the sign-in.

1. The user makes a Google Cloud project, turns on the Calendar and Tasks APIs, and creates an OAuth client of type Desktop app.
2. Save its JSON somewhere private, and turn the switch on, then paste its path in the box Settings, Google shows (`mcp.googleCredentials`).
3. Turn on the switch on the Infrastructure page.
4. Start a new chat in Ask. The first calendar or task request opens Google's sign-in page.

Ask before inviting people or deleting events.
