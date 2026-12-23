<?php
// Runs when the plugin is deleted: running auctions are cancelled, and the key stops working.
defined( 'WP_UNINSTALL_PLUGIN' ) || exit;

require __DIR__ . '/includes/client.php';
if ( card_auctions_connected() ) {
	card_auctions_send_event( array( 'event' => 'uninstalled' ) );
}
delete_option( 'card_auctions' );
delete_post_meta_by_key( '_card_auction' );
delete_post_meta_by_key( '_card_auction_facts' );
