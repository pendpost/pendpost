// playbooks.mjs - the PROSE source of truth for per-platform vendor onboarding:
// the portal to open, the app/products to create, the OAuth scopes to request, the
// ordered steps, and the failures operators hit most. It is the "how do I actually
// connect this lane" companion to setup.mjs's machine-readable gap signal.
//
// WHY this is plain English DATA and NOT routed through t(): these are AUTHORITATIVE
// vendor instructions (Meta/LinkedIn/X/Google portal flows, exact scope strings, exact
// env var names, exact CLI invocations). Translating them would risk drifting a
// load-bearing scope name or portal label out of sync with the vendor; a mistranslated
// scope is a broken connect. The UI may localize the SHORT chrome around this prose
// (headings, "copy", "open portal") via t(), but the playbook body stays English.
//
// FROZEN field set per entry (C5) - PROSE ONLY:
//   { portalUrl, appToCreate, productsToAdd:[], scopes:[],
//     steps:[{ title, detail, env?, field?, cli? }],
//     commonFailures:[{ symptom, cause, fix }] }
// It holds NO identifiers / secret summary / connect command - those STAY in
// setup.mjs PLATFORM_SETUP (the load-bearing acctField/required/connect), so there is
// exactly one home for each fact. Keyed by the SAME platform list as setup.mjs; the
// key-parity test (test/playbooks.test.mjs) guards against drift.

export const PLAYBOOKS = {
  meta: {
    portalUrl: 'https://developers.facebook.com/apps',
    appToCreate: 'a Business app',
    productsToAdd: ['Instagram Graph API', 'Facebook Login for Business'],
    scopes: [
      'instagram_basic',
      'instagram_content_publish',
      'instagram_manage_comments',
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_posts',
      'business_management',
    ],
    steps: [
      {
        title: 'Create a Business app',
        detail:
          'In the Meta App Dashboard, create a new app and choose the "Business" type. ' +
          'Note its App ID and App Secret (App Settings -> Basic).',
        env: 'META_APP_ID, META_APP_SECRET',
      },
      {
        title: 'Add the publishing products',
        detail:
          'Add the "Instagram Graph API" and "Facebook Login for Business" products to the app. ' +
          'Instagram publishing requires a Facebook Page connected to an Instagram professional (Business or Creator) account.',
      },
      {
        title: 'Link the Page to the Instagram account',
        detail:
          'In the Page settings, link the Facebook Page to the Instagram professional account that will publish. ' +
          'Record the Page ID and the Instagram User ID the app will post as.',
        field: 'metaPageId, metaIgUserId',
      },
      {
        title: 'Mint a long-lived System User token',
        detail:
          'In Business Settings -> System Users, create a System User, assign it the Page with full control, and generate a token ' +
          'granting the scopes above. Then paste it into the Meta card in pendpost Setup and press Connect. pendpost exchanges it for a long-lived Page token on this computer.',
        cli:
          'node scripts/meta-social.mjs setup-system-user --system-user-token <SYSTEM_USER_TOKEN> ' +
          '--page-id <ID> --app-id <ID> --app-secret <S> --client <client-id>',
        env: 'META_PAGE_ID, META_IG_USER_ID, META_SYSTEM_USER_TOKEN',
      },
    ],
    commonFailures: [
      {
        symptom: 'Publishing returns a permissions error even though the token works for reads.',
        cause: 'The token was minted without the instagram_content_publish scope.',
        fix: 'Re-generate the System User token with instagram_content_publish (and instagram_basic) granted, then connect Meta again in pendpost Setup with the new token.',
      },
      {
        symptom: 'The API reports no Instagram account is available for the Page.',
        cause: 'The Facebook Page is not linked to an Instagram professional account.',
        fix: 'Link the Page to an Instagram Business or Creator account in Page settings, then re-check the lane.',
      },
      {
        symptom: 'Facebook photo or multi-photo posts fail with a permissions error while reels and Instagram publish.',
        cause: 'The token lacks pages_manage_posts, which /{page-id}/photos and /{page-id}/feed require.',
        fix: 'Re-generate the System User token with pages_manage_posts granted (the Page assigned with full control), then connect Meta again in pendpost Setup with the new token.',
      },
      {
        symptom: 'Calls 404 or post to the wrong place.',
        cause: 'The configured Page ID belongs to a different Page than the one the token controls.',
        fix: 'Confirm the Page ID (META_PAGE_ID) matches the Page the System User was granted, and the IG User ID belongs to that Page.',
      },
      {
        symptom: 'Instagram comments show the author as "unknown", or replies to Instagram comments fail.',
        cause: 'The token lacks instagram_manage_comments. Since August 2024 Meta only returns who wrote an Instagram comment, and only accepts replies, with that permission.',
        fix: 'Re-generate the System User token with instagram_manage_comments granted, then connect Meta again in pendpost Setup with the new token.',
      },
    ],
  },

  linkedin: {
    portalUrl: 'https://www.linkedin.com/developers/apps',
    appToCreate: 'an app associated with a Company Page you administer',
    productsToAdd: [
      'Community Management API',
      'Share on LinkedIn',
      'Sign In with LinkedIn using OpenID Connect',
    ],
    scopes: [
      'w_member_social',
      'r_organization_social',
      'w_organization_social',
      'rw_organization_admin',
    ],
    steps: [
      {
        title: 'Create the app',
        detail:
          'Create a LinkedIn developer app and associate it with the Company Page you will publish for. ' +
          'You must hold an admin role on that Page for organization posting to work.',
      },
      {
        title: 'Request the products',
        detail:
          'Under the Products tab, request the "Community Management API" plus "Share on LinkedIn" and "Sign In with LinkedIn". ' +
          'Organization (Company Page) posting requires the Community Management API; member posting needs Share on LinkedIn. ' +
          'Some products require review and may stay pending until approved.',
      },
      {
        title: 'Record the organization URN',
        detail:
          'Find the Company Page ID and form its URN as urn:li:organization:<digits>. ' +
          'This is the target the engine posts to.',
        field: 'linkedinOrgUrn',
      },
      {
        title: 'Run the OAuth flow',
        detail:
          'Paste the Client ID and Client Secret into the LinkedIn card in pendpost Setup and press Connect. The browser opens for the consent, ' +
          'and pendpost stores the access + refresh tokens on this computer. ' +
          'With "Share on LinkedIn" + "Sign In with LinkedIn" granted, the flow also captures your personal-profile URN automatically, ' +
          'unlocking the per-post "Personal profile" option in the composer (the default stays the Company Page).',
        cli: 'node scripts/linkedin-social.mjs auth --client <client-id>',
      },
    ],
    commonFailures: [
      {
        symptom: 'Organization posts are rejected with an authorization error.',
        cause: 'The authorizing member is not an admin of the Company Page.',
        fix: 'Grant the member a page admin role on the Company Page, then connect it again in pendpost Setup.',
      },
      {
        symptom: 'The requested scope is denied at authorization time.',
        cause: 'The Community Management API product is still pending review or not added.',
        fix: 'Add and wait for approval of the Community Management API product, then re-authorize.',
      },
      {
        symptom: 'A post set to publish on the personal profile is blocked ("member posting needs a captured person URN").',
        cause: 'The token was minted before member posting was set up, so no personal-profile URN was captured (w_member_social + Sign In with LinkedIn not both granted at auth time).',
        fix: 'Connect it again in pendpost Setup with "Share on LinkedIn" and "Sign In with LinkedIn" granted; the flow captures the person URN and the block clears.',
      },
      {
        symptom: 'Posts succeed but appear under the wrong organization (or 404).',
        cause: 'The configured org URN points at the wrong Company Page.',
        fix: 'Verify LINKEDIN_ORG_URN is urn:li:organization:<digits> for the intended Page.',
      },
    ],
  },

  x: {
    portalUrl: 'https://developer.x.com/en/portal/dashboard',
    appToCreate: 'a Project, then an App inside it',
    productsToAdd: ['User authentication settings: OAuth 1.0a (Read and Write)'],
    scopes: [
      // OAuth 2.0 PKCE alternative scopes (OAuth 1.0a does not use scope strings).
      // Kept in lockstep with SCOPES in scripts/x-social.mjs.
      'tweet.read',
      'tweet.write',
      'users.read',
      'media.write',
      'offline.access',
      // Inbound X Activity round-trip (spec 23): read the mentions/replies/likes/
      // follows/DMs the inbox surfaces, and dm.write to answer a direct message.
      'dm.read',
      'like.read',
      'follows.read',
      'dm.write',
    ],
    steps: [
      {
        title: 'Create a Project and an App',
        detail:
          'In the X developer portal, create a Project and add an App inside it. Standalone apps cannot post; the App must live in a Project.',
      },
      {
        title: 'Set User authentication to Read and Write FIRST',
        detail:
          'Open the App\'s "User authentication settings" and set the app permissions to "Read and Write" BEFORE generating any tokens. ' +
          'Generating tokens while the app is Read-only mints read-only tokens.',
      },
      {
        title: 'Generate OAuth 1.0a keys and tokens (recommended)',
        detail:
          'OAuth 1.0a is the recommended path. Generate BOTH the API Key/Secret (consumer keys) AND the Access Token/Secret. ' +
          'Order matters: if you regenerate the API Key/Secret, regenerate the Access Token/Secret AFTERWARD, or the old access token is invalidated.',
        env: 'X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_TOKEN_SECRET',
      },
      {
        title: 'OAuth 2.0 PKCE alternative',
        detail:
          'If you prefer OAuth 2.0 with PKCE, request the scopes above and set the callback URL to http://localhost:8087/callback, ' +
          'then paste the Client ID and Client Secret into the X card in pendpost Setup and press Connect. The browser opens for the consent.',
        cli: 'node scripts/x-social.mjs auth --client <client-id>',
        field: 'xHandle',
      },
    ],
    commonFailures: [
      {
        symptom: '401 "Could not authenticate you" (code 32).',
        cause: 'A key or token was hand-typed and is subtly wrong, or the signature inputs are mismatched.',
        fix: 'Copy each value directly from the portal (do not retype), confirm all four OAuth 1.0a values belong to the same app, and connect X again.',
      },
      {
        symptom: 'Auth worked yesterday but now fails.',
        cause: 'The API Key/Secret was regenerated, which invalidated the previously issued Access Token/Secret.',
        fix: 'Regenerate the Access Token/Secret AFTER any API Key/Secret change, then update all four values.',
      },
      {
        symptom: 'Reads work but posting is forbidden.',
        cause: 'The app was left at Read-only permissions when the tokens were generated.',
        fix: 'Set User authentication to "Read and Write", regenerate the Access Token/Secret, and connect X again.',
      },
    ],
  },

  youtube: {
    portalUrl: 'https://console.cloud.google.com/apis/credentials',
    appToCreate: 'a Google Cloud project with an OAuth 2.0 client',
    productsToAdd: ['YouTube Data API v3'],
    scopes: ['https://www.googleapis.com/auth/youtube.force-ssl'],
    steps: [
      {
        title: 'Create a project and enable the API',
        detail:
          'In Google Cloud Console, create a project and enable "YouTube Data API v3" under APIs & Services -> Library.',
      },
      {
        title: 'Publish the consent screen to Production',
        detail:
          'On the OAuth consent screen, add the scope https://www.googleapis.com/auth/youtube.force-ssl, then publish ' +
          'the app to Production (Google Auth Platform -> Audience -> Publish app). A Production app issues a durable ' +
          'refresh token and only asks you to confirm access once. Leaving it in Testing works for a quick trial but ' +
          'expires the token after 7 days - publish before you rely on it.',
      },
      {
        title: 'Create the OAuth client',
        detail:
          'Create an OAuth 2.0 client (Desktop or Web application). For a Web client, add the redirect URI ' +
          'http://localhost:8088/callback. Record the client ID and client secret.',
        env: 'YT_CLIENT_ID, YT_CLIENT_SECRET',
      },
      {
        title: 'Run the OAuth flow to mint a refresh token',
        detail:
          'Paste the Client ID and Client Secret into the YouTube card in pendpost Setup and press Connect. The browser opens for the consent, ' +
          'and pendpost stores the refresh token on this computer. ' +
          'Expect a one-time "Google hasn\'t verified this app" screen - that is normal for your own bring-your-own ' +
          'app: click Advanced -> Go to pendpost (unsafe) to continue. No Google verification is needed.',
        cli: 'node scripts/yt-social.mjs auth --client <client-id>',
        env: 'YT_REFRESH_TOKEN',
      },
    ],
    commonFailures: [
      {
        symptom: 'No refresh token is returned, so the lane cannot stay authenticated.',
        cause: 'Google only issues a refresh token on the first consent for a client.',
        fix: 'Force a fresh consent (add prompt=consent / access_type=offline), or revoke prior access for the app and connect it again in pendpost Setup.',
      },
      {
        symptom: 'The token stops working after about a week.',
        cause: 'The consent screen is still in Testing mode, where refresh tokens expire in 7 days.',
        fix: 'Publish the app to Production (step 2) for a long-lived refresh token.',
      },
      {
        symptom: 'Uploads or updates are rejected with insufficient permissions.',
        cause: 'The youtube.force-ssl scope was not granted during consent.',
        fix: 'Add https://www.googleapis.com/auth/youtube.force-ssl to the consent screen and re-authorize.',
      },
    ],
  },

  telegram: {
    portalUrl: 'https://t.me/BotFather',
    appToCreate: 'a Bot (via @BotFather) that posts to your channel',
    productsToAdd: [],
    scopes: [],
    steps: [
      {
        title: 'Create a bot with BotFather',
        detail:
          'Open Telegram, message @BotFather, send /newbot, and follow the prompts. ' +
          'BotFather hands you an HTTP API token - that is the only credential pendpost needs.',
        env: 'TELEGRAM_BOT_TOKEN',
      },
      {
        title: 'Create the destination channel',
        detail:
          'Create the channel you want to post to. A public channel with an @username gives clean post permalinks; ' +
          'a private channel works too but has no shareable links. Record its @username (or numeric chat id).',
        env: 'TELEGRAM_CHANNEL_ID',
      },
      {
        title: 'Add the bot as a channel admin',
        detail:
          'In the channel, add the bot as an administrator and grant it "Post Messages". ' +
          'Without admin rights the bot cannot publish.',
      },
      {
        title: 'Confirm the connection',
        detail:
          'Press Connect on the Telegram card in pendpost Setup. pendpost checks that the token works and the bot can reach the channel. ' +
          'There is no token exchange - the bot token is static.',
        cli: 'node scripts/telegram-social.mjs auth --client <client-id>',
      },
    ],
    commonFailures: [
      {
        symptom: 'Publishing returns "Unauthorized".',
        cause: 'The bot token is wrong or was revoked.',
        fix: 'Get a fresh token from @BotFather (/token), update TELEGRAM_BOT_TOKEN, and connect it again in pendpost Setup.',
      },
      {
        symptom: 'Publishing returns "chat not found" or "not enough rights".',
        cause: 'The channel id is wrong, or the bot is not an admin with Post Messages.',
        fix: 'Confirm TELEGRAM_CHANNEL_ID and add the bot as a channel administrator with posting rights.',
      },
    ],
  },

  discord: {
    portalUrl: 'https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks',
    appToCreate: 'an Incoming Webhook on the target channel',
    productsToAdd: [],
    scopes: [],
    steps: [
      {
        title: 'Create a channel webhook',
        detail:
          'In your Discord server, open the target channel\'s settings -> Integrations -> Webhooks -> New Webhook. ' +
          'Name it (e.g. pendpost) and pick the channel it posts to.',
      },
      {
        title: 'Copy the full webhook URL',
        detail:
          'Click "Copy Webhook URL" and copy the ENTIRE value - it ends in a long token. ' +
          'A truncated URL fails with "Invalid Webhook Token".',
        env: 'DISCORD_WEBHOOK_URL',
      },
      {
        title: 'Confirm the connection',
        detail:
          'Press Connect on the Discord card in pendpost Setup. pendpost checks that the webhook answers. There is no OAuth and no token to mint - the URL is the credential.',
        cli: 'node scripts/discord-social.mjs auth --client <client-id>',
      },
    ],
    commonFailures: [
      {
        symptom: 'Publishing returns "Invalid Webhook Token".',
        cause: 'The webhook URL was copied incompletely, or the webhook was deleted.',
        fix: 'Recreate or re-copy the full webhook URL (Channel -> Integrations -> Webhooks), update DISCORD_WEBHOOK_URL, and connect it again in pendpost Setup.',
      },
      {
        symptom: 'Posts 404 after working before.',
        cause: 'The webhook (or its channel) was deleted in Discord.',
        fix: 'Create a new webhook on the channel and update DISCORD_WEBHOOK_URL.',
      },
    ],
  },

  reddit: {
    portalUrl: 'https://www.reddit.com/prefs/apps',
    appToCreate: 'a "script" type app under your Reddit account',
    productsToAdd: [],
    scopes: ['submit', 'identity'],
    steps: [
      {
        title: 'Create a script app',
        detail:
          'Sign in to Reddit, open the apps page, and click "create another app". ' +
          'Choose the "script" type, give it a name, and set the redirect uri to http://localhost:8088 (unused by a script app but required). ' +
          'The id under the app name is your client id; the "secret" field is your client secret.',
        env: 'REDDIT_CLIENT_ID',
      },
      {
        title: 'Record the client secret',
        detail: 'Copy the secret shown next to the app and store it. Treat it like a password.',
        env: 'REDDIT_CLIENT_SECRET',
      },
      {
        title: 'Set the posting account credentials',
        detail:
          'A script app authenticates as the Reddit account that owns it, using a password grant. ' +
          'Set the username and password of that account. Use a dedicated posting account, not a shared admin login.',
        env: 'REDDIT_USERNAME, REDDIT_PASSWORD',
      },
      {
        title: 'Pick the target subreddit',
        detail:
          'Set the subreddit you publish to (without the r/ prefix). The account must have permission to post there, ' +
          'and the subreddit rules must allow the kind of content you send.',
        env: 'REDDIT_SUBREDDIT',
      },
      {
        title: 'Confirm the connection',
        detail:
          'Press Connect on the Reddit card in pendpost Setup. pendpost signs in with these values and reads your identity back. ' +
          'Note the API free tier is non-commercial and rate limited; high-volume or commercial use needs an approved plan.',
        cli: 'node scripts/reddit-social.mjs auth --client <client-id>',
      },
      {
        title: 'Radar search (beta)',
        detail:
          'The SAME script app also powers Radar (beta) social listening: its `radar` verb searches Reddit for your saved buyer-intent queries. ' +
          'No extra credentials are needed - the four keys above (REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET / REDDIT_USERNAME / REDDIT_PASSWORD) are enough. ' +
          'Reddit Data API Terms restrict large-scale/commercial data use, so keep it BYO-key and rate-limited; single-project self-hosted search is in-bounds.',
        cli: 'node scripts/reddit-social.mjs radar --query \'{"keywords":["buffer alternative"],"subreddits":["SocialMediaMarketing"]}\'',
      },
    ],
    commonFailures: [
      {
        symptom: 'auth returns "401 Unauthorized".',
        cause: 'The client id/secret pair is wrong, or the app is not a "script" type.',
        fix: 'Recreate the app as a "script" type and copy the id (under the name) and secret exactly into REDDIT_CLIENT_ID / REDDIT_CLIENT_SECRET.',
      },
      {
        symptom: 'auth returns "invalid_grant".',
        cause: 'The account username or password is wrong, or the account has two-factor login enabled.',
        fix: 'Check REDDIT_USERNAME / REDDIT_PASSWORD. Password grant does not support 2FA accounts; use a posting account without 2FA.',
      },
      {
        symptom: 'Publishing returns "SUBREDDIT_NOTALLOWED" or a rules error.',
        cause: 'The account cannot post to that subreddit, or the content breaks subreddit rules.',
        fix: 'Confirm REDDIT_SUBREDDIT, the account has posting access there, and the post matches the subreddit rules.',
      },
    ],
  },

  pinterest: {
    portalUrl: 'https://developers.pinterest.com/apps/',
    appToCreate: 'a Pinterest developer app with the v5 API enabled',
    productsToAdd: [],
    // media:write (spec 17) is needed to register/upload a native video pin;
    // boards:read + pins:write already cover board-section reads + image pins.
    scopes: ['boards:read', 'pins:read', 'pins:write', 'media:write'],
    steps: [
      {
        title: 'Create a developer app',
        detail:
          'Open the Pinterest developer portal and create an app. New apps start with Trial access, ' +
          'which can post only to the app owner\'s own account; Standard access (a separate review) is needed for broader use. ' +
          'Trial access is enough to publish to your own boards.',
        env: 'PINTEREST_APP_ID',
      },
      {
        title: 'Record the app secret',
        detail: 'Copy the app secret from the app settings and store it. It is used as HTTP Basic auth on the token endpoint.',
        env: 'PINTEREST_APP_SECRET',
      },
      {
        title: 'Add the redirect uri',
        detail:
          'In the app settings, add the redirect uri exactly: http://127.0.0.1:8088/oauth/pinterest/callback . ' +
          'pendpost runs a local loopback server on that address to receive the authorization code.',
      },
      {
        title: 'Pick the target board',
        detail:
          'Choose the board pins are published to and record its id. The card lists your boards after you connect.',
        env: 'PINTEREST_BOARD_ID',
      },
      {
        title: 'Authorize',
        detail:
          'Paste the App ID and App secret into the Pinterest card in pendpost Setup and press Connect. pendpost opens the consent screen, exchanges the code for an access + refresh token, ' +
          'and stores the expiry. The access token is short-lived and is refreshed automatically before it expires.',
        cli: 'node scripts/pinterest-social.mjs auth --client <client-id>',
      },
    ],
    commonFailures: [
      {
        symptom: 'The consent screen rejects the redirect uri.',
        cause: 'The redirect uri in the app settings does not match the loopback address exactly.',
        fix: 'Add http://127.0.0.1:8088/oauth/pinterest/callback to the app, with no trailing slash difference, and retry.',
      },
      {
        symptom: 'Publishing returns a 403 about access level.',
        cause: 'The app is in Trial access and is targeting an account other than the app owner.',
        fix: 'Publish to the app owner\'s own boards while in Trial, or apply for Standard access to post more broadly.',
      },
      {
        symptom: 'Posting fails with an expired-token error.',
        cause: 'The stored refresh token was revoked or rotated out.',
        fix: 'Connect it again in pendpost Setup to mint a fresh access + refresh token pair.',
      },
      {
        symptom: 'A native video pin fails needing the media:write scope.',
        cause: 'The connected token was minted before media:write was added to this app\'s scope request.',
        fix: 'Connect it again in pendpost Setup and grant media:write - image pins and board sections keep working on the old token in the meantime.',
      },
    ],
  },

  tiktok: {
    portalUrl: 'https://developers.tiktok.com/apps/',
    appToCreate: 'a TikTok developer app with Login Kit and the Content Posting API',
    productsToAdd: ['Login Kit', 'Content Posting API'],
    scopes: ['user.info.basic', 'video.upload', 'video.publish'],
    steps: [
      {
        title: 'Create a developer app',
        detail:
          'Open the TikTok developer portal and create an app. Add the Login Kit and Content Posting API products. ' +
          'Copy the client key and client secret from the app credentials.',
        env: 'TIKTOK_CLIENT_KEY',
      },
      {
        title: 'Record the client secret',
        detail: 'Copy the client secret and store it. It is used on the token exchange and refresh calls.',
        env: 'TIKTOK_CLIENT_SECRET',
      },
      {
        title: 'Add the redirect uri',
        detail:
          'In the app settings, register the redirect uri exactly: http://127.0.0.1:8088/oauth/tiktok/callback . ' +
          'pendpost runs a local loopback server there to receive the authorization code.',
        env: 'TIKTOK_REDIRECT_URI',
      },
      {
        title: 'Authorize',
        detail:
          'Paste the Client key and Client secret into the TikTok card in pendpost Setup and press Connect. pendpost opens the consent screen for the user.info.basic, video.upload, and video.publish scopes, ' +
          'exchanges the code, and stores the access + refresh tokens with their expiry. The access token is refreshed automatically.',
        cli: 'node scripts/tiktok-social.mjs auth --client <client-id>',
      },
      {
        title: 'Note the audit gate',
        detail:
          'Until your app passes TikTok content-posting audit, posts are restricted to SELF_ONLY (visible only to the posting account). ' +
          'Submit the app for audit to publish publicly.',
      },
    ],
    commonFailures: [
      {
        symptom: 'The consent screen rejects the redirect uri.',
        cause: 'The redirect uri in the app settings does not match the loopback address pendpost uses.',
        fix: 'Register http://127.0.0.1:8088/oauth/tiktok/callback in the app and set TIKTOK_REDIRECT_URI to the same value.',
      },
      {
        symptom: 'A scope error during authorization.',
        cause: 'The app does not have the Content Posting API or the requested scopes approved.',
        fix: 'Add the Content Posting API product and request the video.upload and video.publish scopes for the app.',
      },
      {
        symptom: 'Posts publish but are not publicly visible.',
        cause: 'The app has not passed content-posting audit, so posts are forced to SELF_ONLY.',
        fix: 'Submit the app for TikTok audit; until then expect SELF_ONLY visibility.',
      },
    ],
  },
  mastodon: {
    portalUrl: 'https://joinmastodon.org/servers',
    appToCreate: 'an application under your account\'s Preferences > Development (no developer program, no review)',
    productsToAdd: [],
    scopes: ['read', 'write:statuses', 'write:media', 'write:accounts', 'write:follows'],
    steps: [
      {
        title: 'Pick your instance',
        detail:
          'Mastodon is federated: your account lives on ONE instance (mastodon.social, your own server, ...) and the engine talks to that '
          + 'instance\'s API directly. Record its base URL, e.g. https://mastodon.social .',
        env: 'MASTODON_INSTANCE_URL',
      },
      {
        title: 'Create an application',
        detail:
          'Log in to the instance in a browser and open Preferences > Development > New application. Name it (e.g. pendpost), grant the '
          + 'read, write:statuses, write:media, write:accounts and write:follows scopes, and save. write:accounts covers pinning a status '
          + 'to the profile and editing the profile itself; write:follows covers follow/unfollow. No callback URL is needed - the engine '
          + 'uses the app\'s own access token.',
      },
      {
        title: 'Copy the access token',
        detail: 'Open the application you just created and copy "Your access token" - a static token that never expires unless you regenerate it.',
        env: 'MASTODON_ACCESS_TOKEN',
      },
      {
        title: 'Validate',
        detail: 'Press Connect on the Mastodon card in pendpost Setup. pendpost checks the token and records your @handle for the account link.',
        cli: 'node scripts/mastodon-social.mjs auth --client <client-id>',
      },
    ],
    commonFailures: [
      {
        symptom: 'HTTP 401 on auth or publish.',
        cause: 'The token was regenerated on the instance, or it belongs to a different instance than MASTODON_INSTANCE_URL.',
        fix: 'Confirm the instance URL matches where the app was created, regenerate the token there, and reconnect.',
      },
      {
        symptom: 'HTTP 422 on publish for a long post.',
        cause: 'The instance caps status length (500 chars by default; instance-configurable).',
        fix: 'Shorten the caption (or the mastodonCaption override) below the instance cap.',
      },
      {
        symptom: 'Media posts fail while text posts work.',
        cause: 'The application is missing the write:media scope.',
        fix: 'Recreate the application with read, write:statuses AND write:media, then reconnect with the new token.',
      },
      {
        symptom: 'Pin/unpin, follow/unfollow, or profile editing degrade to "needs_scope" (an "Authorize" prompt in the app).',
        cause: 'The token was minted before the application had the write:accounts and write:follows scopes.',
        fix: 'Recreate the application with ALL FIVE scopes (read, write:statuses, write:media, write:accounts, write:follows), then reconnect with the new token.',
      },
    ],
  },
  wordpress: {
    portalUrl: 'https://wordpress.org/documentation/article/application-passwords/',
    appToCreate: 'an application password on the posting user (no app, no OAuth, no review)',
    productsToAdd: [],
    scopes: [],
    steps: [
      {
        title: 'Record the site URL',
        detail:
          'The engine talks to the site\'s own REST API at <site>/wp-json/wp/v2 - enabled by default on WordPress 5.6+. '
          + 'Record the site root, e.g. https://blog.example.com .',
        env: 'WORDPRESS_SITE_URL',
      },
      {
        title: 'Pick the posting user',
        detail: 'Posts publish as this user, so use an Author/Editor account you control. Record its username (login name, not the display name).',
        env: 'WORDPRESS_USERNAME',
      },
      {
        title: 'Create an application password',
        detail:
          'In wp-admin open Users > Profile > Application Passwords, name it (e.g. pendpost) and create it. Copy the generated password '
          + 'immediately - WordPress shows it once. Spaces in it are fine (they are part of the display format and accepted verbatim).',
        env: 'WORDPRESS_APP_PASSWORD',
      },
      {
        title: 'Validate',
        detail: 'Press Connect on the WordPress card in pendpost Setup. pendpost checks that the account can publish posts.',
        cli: 'node scripts/wordpress-social.mjs auth --client <client-id>',
      },
    ],
    commonFailures: [
      {
        symptom: 'HTTP 401 with rest_cannot_access or a login error.',
        cause: 'Application passwords are disabled (some security plugins turn them off) or the site forces basic-auth off over HTTP.',
        fix: 'Serve the site over HTTPS, re-enable application passwords in the security plugin, and mint a fresh password.',
      },
      {
        symptom: 'HTTP 403 on publish while auth succeeds.',
        cause: 'The posting user\'s role cannot publish (Contributor drafts only).',
        fix: 'Give the user the Author role or higher.',
      },
      {
        symptom: 'Posts publish with broken formatting.',
        cause: 'The markdown body uses constructs outside the engine\'s documented subset (lib/markdown.mjs).',
        fix: 'Stick to the subset (headings, lists, links, emphasis, code, quotes, images) - or paste pre-rendered HTML into the body.',
      },
    ],
  },
  ghost: {
    portalUrl: 'https://ghost.org/docs/admin-api/',
    appToCreate: 'a custom integration under Settings > Integrations (no review)',
    productsToAdd: [],
    scopes: [],
    steps: [
      {
        title: 'Record the site URL',
        detail: 'The engine talks to the Admin API at <site>/ghost/api/admin . Record the publication\'s root URL, e.g. https://blog.example.com .',
        env: 'GHOST_SITE_URL',
      },
      {
        title: 'Create a custom integration',
        detail:
          'In Ghost admin open Settings > Integrations > Add custom integration, name it (e.g. pendpost) and save. '
          + 'Copy the ADMIN API key - the long id:secret pair (the Content API key is read-only and not enough).',
        env: 'GHOST_ADMIN_API_KEY',
      },
      {
        title: 'Validate',
        detail: 'Press Connect on the Ghost card in pendpost Setup. pendpost checks the key by reading the site record.',
        cli: 'node scripts/ghost-social.mjs auth --client <client-id>',
      },
      {
        title: 'Newsletter opt-in (optional)',
        detail:
          'A post with "also send as newsletter" enabled emails your members on publish, via the first ACTIVE newsletter. '
          + 'Ghost only sends that email on the draft-to-published transition - the engine handles this, but the flag cannot be re-fired later.',
      },
    ],
    commonFailures: [
      {
        symptom: 'HTTP 401 UNAUTHORIZED on every call.',
        cause: 'The Content API key was copied instead of the Admin API key, or the integration was deleted.',
        fix: 'Copy the ADMIN API key (id:secret) from the custom integration and reconnect.',
      },
      {
        symptom: 'Publish succeeds but no newsletter email arrives.',
        cause: 'No active newsletter exists, members are zero, or the post was already published without the flag.',
        fix: 'Activate a newsletter under Settings > Newsletters and re-check member signups; the email only fires on first publish.',
      },
    ],
  },
  nostr: {
    portalUrl: 'https://nostr.com',
    appToCreate: 'nothing - Nostr has no accounts, only a keypair you mint yourself',
    productsToAdd: [],
    scopes: [],
    steps: [
      {
        title: 'Mint (or import) a keypair',
        detail:
          'Press "Create a new key" on the Nostr card in pendpost Setup, or paste an existing nsec from any Nostr client. '
          + 'The nsec IS the account - anyone holding it can post as you, so treat it like a password.',
        cli: 'node scripts/nostr-social.mjs keygen --save',
        env: 'NOSTR_PRIVATE_KEY',
      },
      {
        title: 'Choose relays',
        detail:
          'Posts are published to every relay in the comma-separated list; one acceptance counts as published. '
          + 'Public defaults like wss://relay.damus.io,wss://nos.lol work; a private relay works too.',
        env: 'NOSTR_RELAYS',
      },
      {
        title: 'Validate',
        detail: 'Press Connect on the Nostr card in pendpost Setup. pendpost derives your npub and checks that at least one relay answers.',
        cli: 'node scripts/nostr-social.mjs auth --client <client-id>',
      },
      {
        title: 'Know the lane\'s shape',
        detail:
          'Two shapes: kind-1 short notes and, via type=nostr-longform, NIP-23 long-form articles (kind 30023) that edit in place on re-publish. '
          + 'Media rides an optional NIP-96 file server (set NOSTR_MEDIA_SERVER): an article carries a header image and a short note embeds an '
          + 'attached image via a NIP-92 imeta tag; without a media server a media post publishes its text only. Deletion is a request (NIP-09) that relays may ignore.',
      },
    ],
    commonFailures: [
      {
        symptom: 'auth reports no reachable relay.',
        cause: 'The relay URLs are wrong (must be ws:// or wss://) or the relay is down/blocking writes.',
        fix: 'Test with a known-good public relay (wss://relay.damus.io) and connect it again in pendpost Setup.',
      },
      {
        symptom: 'The engine refuses to start with a WebSocket error.',
        cause: 'Node is older than 22, so the global WebSocket client is missing.',
        fix: 'Upgrade Node to 22+ for the nostr lane (the other lanes run on 20).',
      },
    ],
  },
  gbp: {
    portalUrl: 'https://console.cloud.google.com/apis/credentials',
    appToCreate: 'a Google Cloud OAuth client (Desktop/Web) with the Business Profile APIs enabled',
    productsToAdd: ['My Business Account Management API', 'My Business Business Information API', 'Google My Business API (v4)'],
    scopes: ['https://www.googleapis.com/auth/business.manage'],
    steps: [
      {
        title: 'Request Business Profile API access',
        detail:
          'Google gates the Business Profile APIs behind a per-project access request (the form at '
          + 'https://developers.google.com/my-business/content/prereqs). Until approved, every call returns 403 - the lane stays beta.',
      },
      {
        title: 'Create the OAuth client',
        detail:
          'In the Cloud console create OAuth credentials, enable the Business Profile APIs above, and register the loopback redirect '
          + 'http://127.0.0.1:8088/oauth/gbp/callback . Copy the client id and secret.',
        env: 'GBP_CLIENT_ID, GBP_CLIENT_SECRET',
      },
      {
        title: 'Authorize',
        detail:
          'Paste the Client ID and Client Secret into the Google Business Profile card in pendpost Setup and press Connect. pendpost opens the consent screen for business.manage, exchanges the code, stores the tokens, and - once the API '
          + 'access is approved - offers your account and location ids for the two identifier fields.',
        cli: 'node scripts/gbp-social.mjs auth --client <client-id>',
      },
      {
        title: 'Set the target location',
        detail: 'Set GBP_ACCOUNT_ID and GBP_LOCATION_ID to the numeric ids of the verified business location posts should appear on.',
        env: 'GBP_ACCOUNT_ID, GBP_LOCATION_ID',
      },
    ],
    commonFailures: [
      {
        symptom: 'Every API call returns 403 after a successful consent.',
        cause: 'The Cloud project has not been approved for the Business Profile APIs yet.',
        fix: 'Submit the access request form and wait for approval; the OAuth token itself is fine.',
      },
      {
        symptom: 'Publish fails with a location error.',
        cause: 'GBP_ACCOUNT_ID/GBP_LOCATION_ID are missing, or the location is not verified/owned by the authorized account.',
        fix: 'Run auth to list candidates, verify the location in the Business Profile manager, and set both ids.',
      },
      {
        symptom: 'The post is created but never becomes visible.',
        cause: 'Google reviews local posts; REJECTED state means a content-policy hit.',
        fix: 'Check verify for the post state and adjust the content (no phone numbers in the summary, policy-safe imagery).',
      },
    ],
  },
};

// The AGENT playbook (spec 41) - SEPARATE from PLAYBOOKS for the same reason
// RADAR_SOURCE_PLAYBOOKS is: those keys are key-parity-locked to the 14 setup PUBLISH
// platforms. The operator's agent CLI is not a publish lane; it is the thing that does the
// researching. There is exactly ONE entry because there is exactly one provider whose flags
// have been proven against the real binary - a second one gets added the day someone proves
// it, not the day someone guesses it.
//
// The first step is a button (lib/agent-login.mjs): the owner clicks and signs in, pendpost runs
// the command and stores the token. The second is the way for an API key or for Windows.
export const AGENT_PLAYBOOK = {
  portalUrl: 'https://claude.com/product/claude-code',
  appToCreate: 'a Claude Code CLI login (a Claude subscription, or an Anthropic API key)',
  productsToAdd: [],
  scopes: [],
  steps: [
    {
      title: 'Connect Claude Code',
      detail:
        'On the Setup page, open "Your agent" and press "Connect Claude Code". pendpost runs the command below for you, the browser opens, you sign in, and pendpost stores the token. The agent needs its own token because pendpost runs in the background and cannot reach your normal login. ' +
        'If you use an Anthropic API key instead of a subscription, or a Windows computer, use the field in the next step.',
      cli: 'claude setup-token',
      env: 'CLAUDE_CODE_OAUTH_TOKEN',
    },
    {
      title: 'Or paste a token',
      detail:
        'Under "For developers" on the same card, paste the token into the masked field (or set CLAUDE_CODE_OAUTH_TOKEN, or ANTHROPIC_API_KEY, in this client\'s .env yourself). ' +
        'pendpost stores it write-only: no tool, route or log can read it back, config_set can never set it, and it is injected only into the env of the agent process pendpost spawns for you. ' +
        'Then press "Check again" - that spawns your agent once and proves it can actually reach pendpost, rather than taking your word for it.',
      env: 'CLAUDE_CODE_OAUTH_TOKEN',
    },
  ],
  commonFailures: [
    {
      symptom: 'The check says "Not logged in - Please run /login".',
      cause: 'No token is stored, so the spawned agent fell back to the interactive keychain login - which a background daemon cannot reach.',
      fix: 'Press "Connect Claude Code" on the agent card in pendpost Setup. Your normal Claude Code login alone is not enough for the background service.',
    },
    {
      symptom: 'The check says your agent ran but never called pendpost_health.',
      cause: 'The agent started but could not reach this daemon\'s MCP endpoint.',
      fix: 'Confirm pendpost is running and that nothing (a firewall, a proxy, a changed PENDPOST_PORT) blocks a local connection to its /mcp endpoint.',
    },
    {
      symptom: 'The check says Claude Code is not installed.',
      cause: 'The `claude` binary is not in a location pendpost looks in.',
      fix: 'Install it (https://claude.com/product/claude-code). If it lives somewhere unusual, point PENDPOST_AGENT_BIN_CLAUDE_CODE at the binary.',
    },
  ],
};

// Radar (beta) SEARCH-source playbooks (spec 33) - SEPARATE from PLAYBOOKS because those
// keys are key-parity-locked to the 14 setup PUBLISH platforms (test/playbooks.test.mjs +
// lib/setup.mjs). Bluesky + Hacker News are LISTENING sources, not publish/setup lanes, so
// their BYO-credential guidance lives here and renders as its own "Radar sources" section
// in AGENTS.md. Reddit's search app is the SAME script app as its publish app, so its
// Radar guidance is a step inside the existing PLAYBOOKS.reddit entry (no duplicate key).
export const RADAR_SOURCE_PLAYBOOKS = {
  bluesky: {
    portalUrl: 'https://bsky.app/settings/app-passwords',
    appToCreate: 'a Bluesky app-password (Radar search only - beta)',
    steps: [
      {
        title: 'Create an app-password',
        detail:
          'Sign in to Bluesky, open Settings -> App Passwords -> Add App Password, name it (e.g. "pendpost Radar"), and copy the generated password. ' +
          'This is NOT your account password - it is a scoped, revocable credential you can delete anytime.',
        env: 'BLUESKY_APP_PASSWORD',
      },
      {
        title: 'Set your handle',
        detail: 'Set your Bluesky handle or DID (e.g. you.bsky.social) as the identifier the session logs in with.',
        env: 'BLUESKY_IDENTIFIER',
      },
      {
        title: 'Confirm the connection (Radar search only)',
        detail:
          'Press Connect on the Bluesky line in the Radar settings. pendpost then finds and reads posts back. Bluesky is a Radar SEARCH source in this release - ' +
          'pendpost does not publish to Bluesky here (publishing stays a cloud-side capability).',
        cli: 'node scripts/bluesky-social.mjs radar --query \'{"keywords":["pendpost"]}\'',
      },
    ],
    commonFailures: [
      {
        symptom: 'createSession returns "Invalid identifier or password".',
        cause: 'The handle or app-password is wrong, or the account login password was used instead of an app-password.',
        fix: 'Use your full handle (you.bsky.social) as BLUESKY_IDENTIFIER and an APP-password (Settings -> App Passwords), not your login password, as BLUESKY_APP_PASSWORD.',
      },
      {
        symptom: 'searchPosts returns HTTP 429.',
        cause: 'The PDS is rate-limiting the app-password session.',
        fix: 'Radar surfaces the rate-limit inline and retries on the next scan; reduce scan frequency or narrow the query.',
      },
    ],
  },
  hackernews: {
    portalUrl: 'https://hn.algolia.com/api',
    appToCreate: 'nothing - the HN Algolia search index is public (no auth, no write API)',
    steps: [
      {
        title: 'No setup required',
        detail:
          'Hacker News search needs NO credentials - the Algolia index is public. It is SURFACE-ONLY (no write API), ' +
          'so Radar marks HN signals copy-paste-only: there is no reply/queue action, you act on them by hand.',
        cli: 'node scripts/hacker-news-social.mjs radar --query \'{"keywords":["schedule social posts"]}\'',
      },
    ],
    commonFailures: [
      {
        symptom: 'The HN source shows a rate-limit note.',
        cause: 'The Algolia index throttled the request (~10k req/h shared).',
        fix: 'Radar retries on the next scan; no action needed. Narrow the query if it persists.',
      },
    ],
  },
};
