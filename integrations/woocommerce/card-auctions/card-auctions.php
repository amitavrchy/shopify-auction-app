<?php
/**
 * Plugin Name: Card Auctions for WooCommerce
 * Description: Auctions for trading cards: open bids, sealed bids, falling prices and offers, with invoices through WooCommerce.
 * Version: 0.1.0
 * Requires at least: 6.5
 * Requires PHP: 7.4
 * Requires Plugins: woocommerce
 * Text Domain: card-auctions
 */

defined( 'ABSPATH' ) || exit;

define( 'CARD_AUCTIONS_VERSION', '0.1.0' );
define( 'CARD_AUCTIONS_DIR', plugin_dir_path( __FILE__ ) );
define( 'CARD_AUCTIONS_URL', plugin_dir_url( __FILE__ ) );

// We read and write orders only through WooCommerce's own classes.
add_action( 'before_woocommerce_init', function () {
	if ( class_exists( '\Automattic\WooCommerce\Utilities\FeaturesUtil' ) ) {
		\Automattic\WooCommerce\Utilities\FeaturesUtil::declare_compatibility( 'custom_order_tables', __FILE__, true );
	}
} );

add_action( 'plugins_loaded', function () {
	if ( ! class_exists( 'WooCommerce' ) ) {
		return;
	}
	require CARD_AUCTIONS_DIR . 'includes/client.php';
	require CARD_AUCTIONS_DIR . 'includes/store.php';
	require CARD_AUCTIONS_DIR . 'includes/storefront.php';
	if ( is_admin() ) {
		require CARD_AUCTIONS_DIR . 'includes/admin.php';
	}
} );
