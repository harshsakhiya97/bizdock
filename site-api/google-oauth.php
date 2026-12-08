<?php
// https://bizdock.in/api/google-oauth.php — "Connect Google Ads": Google sends the user back here after they allow BizDock.
// Google only accepts the redirect set in BizDock's OAuth client (on bizdock.in), so this hands the visit on to BizDock's google-oauth function
// with the same query (code, state). Deployed with `npm run deploy:api` from the bizdock admin folder.
$target = 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/google-oauth';
$q = isset($_SERVER['QUERY_STRING']) ? $_SERVER['QUERY_STRING'] : '';
header('Cache-Control: no-store');
header('Location: ' . $target . ($q !== '' ? '?' . $q : ''), true, 302);
exit;
