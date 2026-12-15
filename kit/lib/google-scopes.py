# Starts workspace-mcp (the Google connector, kit/recipes.json `google`) so that it asks Google for exactly the
# scopes in TASKDESK_GOOGLE_SCOPES (space separated) plus openid and the email address, and offers only the tools
# those scopes can run. Taskdesk Cloud's Google app is verified for a fixed list of scopes and the sign-in must ask
# for exactly that list (kit/lib/googleclient.mjs `cloudScopes`, docs/cloud-clients.md); workspace-mcp itself asks
# for every scope of each service it loads.
#
# Run inside workspace-mcp's own environment: uvx --from workspace-mcp@<version> python google-scopes.py <its args>.
# Without TASKDESK_GOOGLE_SCOPES it starts workspace-mcp unchanged.
import os
import sys

wanted = os.environ.get("TASKDESK_GOOGLE_SCOPES", "").split()

if wanted:
    import auth.scopes as scopes

    exact = sorted({scopes.OPENID_SCOPE, scopes.USERINFO_EMAIL_SCOPE, *wanted})

    def exact_scopes(enabled_tools=None):
        return list(exact)

    # Every sign-in, refresh check and the tool gate read these (get_current_scopes calls get_scopes_for_tools).
    scopes.get_scopes_for_tools = exact_scopes
    scopes.SCOPES = list(exact)
    scopes.BASE_SCOPES = [scopes.USERINFO_EMAIL_SCOPE, scopes.OPENID_SCOPE]

    import core.tool_registry as registry

    plain_filter = registry.filter_server_tools

    def filter_server_tools(server):
        removed = plain_filter(server)
        # A tool whose required scopes the list does not cover (Google's own hierarchy, e.g. calendar covers
        # calendar.events) would only fail at its first call: take it out of the list.
        for name, tool in list(registry.get_tool_components(server).items()):
            need = getattr(getattr(tool, "fn", tool), "_required_google_scopes", [])
            if need and not scopes.has_required_scopes(exact, need):
                try:
                    server.local_provider.remove_tool(name)
                    removed += 1
                except Exception as exc:  # keep the server up; the call would fail at Google instead
                    print(f"google-scopes: could not remove {name}: {exc}", file=sys.stderr)
        return removed

    registry.filter_server_tools = filter_server_tools

    if os.environ.get("TASKDESK_GOOGLE_SCOPES_PRINT") == "1":
        # For tests: the scopes a sign-in asks for, then stop.
        print(" ".join(scopes.get_current_scopes()))
        sys.exit(0)

from main import main  # noqa: E402  (after the patch: main binds filter_server_tools at import)

sys.argv[0] = "workspace-mcp"
main()
