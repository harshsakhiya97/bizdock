<?php
// https://bizdock.in/api/zoom-oauth.php — "Connect with Zoom": Zoom sends the user back here after they allow BizDock.
// Zoom only accepts URLs on a verified domain (bizdock.in), so this hands the visit on to BizDock's zoom-oauth function
// with the same query (code, state). Deployed with `npm run deploy:api` from the bizdock admin folder.
$target = 'https://tnnjudehqalkgglzkfik.supabase.co/functions/v1/zoom-oauth';
$q = isset($_SERVER['QUERY_STRING']) ? $_SERVER['QUERY_STRING'] : '';
header('Cache-Control: no-store');
header('Location: ' . $target . ($q !== '' ? '?' . $q : ''), true, 302);
exit;
