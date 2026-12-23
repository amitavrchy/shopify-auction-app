<?php
/** The bid panel, the auction pages and the guard against buying an auction lot the normal way. */
defined( 'ABSPATH' ) || exit;

/* ---- Guard ---- */

/** Open lots, and sold ones until they are paid. The winner pays through the order we made, which this does not touch. */
function card_auctions_blocks_sale( $product ) {
	$id = $product->get_parent_id() ? $product->get_parent_id() : $product->get_id();
	return (bool) get_post_meta( $id, '_card_auction', true );
}
function card_auctions_purchasable( $can, $product ) {
	return $can && ! card_auctions_blocks_sale( $product );
}
// WooCommerce checks this for every way into the cart, and again for what is already in it.
add_filter( 'woocommerce_is_purchasable', 'card_auctions_purchasable', 20, 2 );
add_filter( 'woocommerce_variation_is_purchasable', 'card_auctions_purchasable', 20, 2 );

/* ---- Bid panel ---- */

function card_auctions_words() {
	static $words = null;
	if ( null === $words ) {
		$words = json_decode( file_get_contents( CARD_AUCTIONS_DIR . 'assets/words.json' ), true ); // phpcs:ignore WordPress.WP.AlternativeFunctions
	}
	return $words;
}

/** The script reads its settings from this element. */
function card_auctions_config() {
	static $printed = false;
	if ( $printed ) {
		return;
	}
	$printed = true;
	$words   = card_auctions_words();
	$config  = array(
		'engine'   => card_auctions_option( 'engine' ),
		'shop'     => card_auctions_option( 'shop' ),
		'currency' => get_woocommerce_currency(),
		'locale'   => str_replace( '_', '-', get_locale() ),
		'customer' => is_user_logged_in(),
		'text'     => $words['bid'] + $words['error'],
	);
	echo '<script type="application/json" data-ca-config>' . wp_json_encode( $config, JSON_HEX_TAG | JSON_HEX_AMP ) . '</script>';
	wp_enqueue_style( 'card-auctions', CARD_AUCTIONS_URL . 'assets/auction.css', array(), CARD_AUCTIONS_VERSION );
	wp_enqueue_script( 'card-auctions', CARD_AUCTIONS_URL . 'assets/auction.js', array(), CARD_AUCTIONS_VERSION, true );
}

add_action( 'woocommerce_single_product_summary', function () {
	global $product;
	if ( ! card_auctions_connected() || ! card_auctions_blocks_sale( $product ) ) {
		return;
	}
	card_auctions_config();
	$panel = file_get_contents( CARD_AUCTIONS_DIR . 'assets/bid-panel.html' ); // phpcs:ignore WordPress.WP.AlternativeFunctions
	echo strtr( $panel, array( // phpcs:ignore WordPress.Security.EscapeOutput -- our own file, and every value is escaped here
		'%handle%'   => esc_attr( $product->get_slug() ),
		'%currency%' => esc_html( get_woocommerce_currency() ),
		'%login%'    => esc_url( card_auctions_login_url( $product->get_permalink() ) ),
	) );
	$facts  = get_post_meta( $product->get_id(), '_card_auction_facts', true );
	$labels = array( 'grader' => 'Grader', 'grade' => 'Grade', 'cert_number' => 'Cert number', 'condition' => 'Condition', 'year' => 'Year', 'set_name' => 'Set', 'card_number' => 'Card number' );
	if ( $facts ) {
		echo '<dl class="ca-details">';
		foreach ( $labels as $name => $label ) {
			if ( ! empty( $facts[ $name ] ) ) {
				echo '<div><dt>' . esc_html( $label ) . '</dt><dd>' . esc_html( $facts[ $name ] ) . '</dd></div>';
			}
		}
		echo '</dl>';
	}
}, 25 );

/** The normal price means nothing while the product is in an auction. */
add_filter( 'woocommerce_get_price_html', function ( $html, $product ) {
	if ( is_admin() || ! card_auctions_connected() || ! card_auctions_blocks_sale( $product ) ) {
		return $html;
	}
	return '<span class="ca-in-auction">' . esc_html__( 'In auction', 'card-auctions' ) . '</span>';
}, 20, 2 );

/** [card_auctions_live limit="8"] shows open auctions anywhere. */
add_shortcode( 'card_auctions_live', function ( $attributes ) {
	if ( ! card_auctions_connected() ) {
		return '';
	}
	$attributes = shortcode_atts( array( 'limit' => 8 ), $attributes );
	ob_start();
	card_auctions_config();
	echo strtr( file_get_contents( CARD_AUCTIONS_DIR . 'assets/live-auctions.html' ), array( '%limit%' => (int) $attributes['limit'] ) ); // phpcs:ignore
	return ob_get_clean();
} );

/* ---- Pages under /apps/auction, and addresses the service writes in emails ---- */

function card_auctions_login_url( $return ) {
	return add_query_arg( 'ca_return', rawurlencode( $return ), wc_get_page_permalink( 'myaccount' ) );
}
add_action( 'woocommerce_login_form_end', function () {
	$return = isset( $_GET['ca_return'] ) ? wp_validate_redirect( esc_url_raw( wp_unslash( $_GET['ca_return'] ) ), '' ) : ''; // phpcs:ignore WordPress.Security.NonceVerification
	if ( $return ) {
		echo '<input type="hidden" name="redirect" value="' . esc_attr( $return ) . '">';
	}
} );

add_action( 'template_redirect', function () {
	if ( ! card_auctions_connected() ) {
		return;
	}
	$path = (string) wp_parse_url( isset( $_SERVER['REQUEST_URI'] ) ? esc_url_raw( wp_unslash( $_SERVER['REQUEST_URI'] ) ) : '', PHP_URL_PATH );
	if ( preg_match( '~^/apps/auction(/[\w./-]*)?$~', $path, $match ) && false === strpos( $path, '..' ) ) {
		card_auctions_page( isset( $match[1] ) ? rtrim( $match[1], '/' ) : '' );
	}
	if ( ! is_404() ) {
		return;
	}
	if ( preg_match( '~^/products/([^/]+)/?$~', $path, $match ) ) {
		$post = get_page_by_path( sanitize_title( $match[1] ), OBJECT, 'product' );
		if ( $post ) {
			wp_safe_redirect( get_permalink( $post ) );
			exit;
		}
	}
	if ( '/account/login' === $path ) {
		$return = isset( $_GET['return_url'] ) ? sanitize_text_field( wp_unslash( $_GET['return_url'] ) ) : '/'; // phpcs:ignore WordPress.Security.NonceVerification
		$return = home_url( '/' . ltrim( $return, '/' ) );
		wp_safe_redirect( is_user_logged_in() ? $return : card_auctions_login_url( $return ) );
		exit;
	}
}, 0 );

/** Passes the request on with the logged-in customer's number, and shows the answer inside the theme. */
function card_auctions_page( $path ) {
	$method = isset( $_SERVER['REQUEST_METHOD'] ) && 'POST' === $_SERVER['REQUEST_METHOD'] ? 'POST' : 'GET';
	$query  = isset( $_SERVER['QUERY_STRING'] ) ? $_SERVER['QUERY_STRING'] : ''; // phpcs:ignore WordPress.Security.ValidatedSanitizedInput -- passed on unchanged
	$user   = wp_get_current_user();
	$sent   = array( 'Accept' => 'text/html, application/json' );
	if ( $user->ID ) {
		$sent['X-Customer-Id']   = (string) $user->ID;
		$sent['X-Customer-Name'] = rawurlencode( $user->first_name );
	}
	if ( isset( $_SERVER['CONTENT_TYPE'] ) ) {
		$sent['Content-Type'] = sanitize_text_field( wp_unslash( $_SERVER['CONTENT_TYPE'] ) );
	}
	$body   = 'POST' === $method ? file_get_contents( 'php://input' ) : null; // phpcs:ignore WordPress.WP.AlternativeFunctions
	$answer = card_auctions_request( $method, '/proxy' . $path . ( $query ? '?' . $query : '' ), $body, $sent );
	$status = wp_remote_retrieve_response_code( $answer );
	$type   = (string) wp_remote_retrieve_header( $answer, 'content-type' );
	$html   = wp_remote_retrieve_body( $answer );
	nocache_headers();
	if ( $status && false !== strpos( $type, 'json' ) ) {
		status_header( $status );
		header( 'Content-Type: application/json; charset=utf-8' );
		echo $html; // phpcs:ignore WordPress.Security.EscapeOutput -- JSON from our own service
		exit;
	}
	if ( ! $status || false === strpos( $type, 'html' ) || $status >= 500 ) {
		$status = 502;
		$html   = '<p>' . esc_html__( 'Auctions are not available right now. Try again in a minute.', 'card-auctions' ) . '</p>';
	}
	global $wp_query;
	$wp_query->is_404 = false;
	status_header( $status );
	$title = __( 'Auctions', 'card-auctions' ) . ' - ' . get_bloginfo( 'name' );
	add_filter( 'pre_get_document_title', function () use ( $title ) {
		return $title;
	} );
	$content = function () use ( $html ) {
		card_auctions_config();
		echo $html; // phpcs:ignore WordPress.Security.EscapeOutput -- escaped by our own service
	};
	if ( function_exists( 'wp_is_block_theme' ) && wp_is_block_theme() ) {
		ob_start();
		$content();
		$main   = ob_get_clean();
		$header = do_blocks( '<!-- wp:template-part {"slug":"header","tagName":"header"} /-->' );
		$footer = do_blocks( '<!-- wp:template-part {"slug":"footer","tagName":"footer"} /-->' );
		echo '<!DOCTYPE html><html ' . get_language_attributes() . '><head><meta charset="' . esc_attr( get_bloginfo( 'charset' ) ) . '"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' . esc_html( $title ) . '</title>'; // phpcs:ignore
		wp_head();
		echo '</head><body class="' . esc_attr( implode( ' ', get_body_class() ) ) . '">';
		wp_body_open();
		echo '<div class="wp-site-blocks">' . $header . '<main>' . $main . '</main>' . $footer . '</div>'; // phpcs:ignore
		wp_footer();
		echo '</body></html>';
	} else {
		get_header();
		$content();
		get_footer();
	}
	exit;
}

/* ---- My account menu ---- */
add_filter( 'woocommerce_account_menu_items', function ( $items ) {
	return card_auctions_connected() ? array_slice( $items, 0, 1, true ) + array( 'card-auctions-bids' => __( 'My bids', 'card-auctions' ) ) + $items : $items;
} );
add_filter( 'woocommerce_get_endpoint_url', function ( $url, $endpoint ) {
	return 'card-auctions-bids' === $endpoint ? home_url( '/apps/auction/me' ) : $url;
}, 10, 2 );
