-- Last.fm support was removed from the web app. This drops what 20260520_create_lastfm_integrations.sql
-- created. It is not applied automatically: run it against the project when ready.
drop table if exists public.lastfm_connection_flows;
drop table if exists public.lastfm_connections;
