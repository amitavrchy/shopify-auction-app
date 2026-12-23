<?php
/** Talking to the Card Auctions service. */
defined( 'ABSPATH' ) || exit;

/** Settings of the connection: app (address), key, engine (address) and shop (our name there). */
function card_auctions_option( $name ) {
	$options = get_option( 'card_auctions', array() );
	return isset( $options[ $name ] ) ? $options[ $name ] : '';
}
function card_auctions_connected() {
	return card_auctions_option( 'app' ) && card_auctions_option( 'key' );
}

/** One request to the service. Returns the WordPress answer or a WP_Error. */
function card_auctions_request( $method, $path, $body = null, $headers = array(), $timeout = 10 ) {
	return wp_remote_request( card_auctions_option( 'app' ) . $path, array(
		'method'      => $method,
		'timeout'     => $timeout,
		'redirection' => 0,
		'headers'     => array( 'Authorization' => 'Bearer ' . card_auctions_option( 'key' ) ) + $headers,
		'body'        => $body,
	) );
}

/** The admin pages' requests. Always returns an array with "ok" and, when that is false, "message". */
function card_auctions_admin_call( $method, $fields = null ) {
	$answer = card_auctions_request( $method, '/woo/admin', $fields, array(), 20 );
	if ( is_wp_error( $answer ) ) {
		return array( 'ok' => false, 'message' => __( 'The auction service did not answer. Try again in a minute.', 'card-auctions' ) );
	}
	if ( 401 === wp_remote_retrieve_response_code( $answer ) ) {
		return array( 'ok' => false, 'message' => __( 'The connection key is not valid. Ask for a new one.', 'card-auctions' ) );
	}
	$data = json_decode( wp_remote_retrieve_body( $answer ), true );
	return is_array( $data ) && isset( $data['ok'] ) ? $data
		: array( 'ok' => false, 'message' => __( 'The auction service could not do that. Try again in a minute.', 'card-auctions' ) );
}

/** Returns the decoded answer, or null when the service did not take the event. */
function card_auctions_send_event( $event ) {
	$answer = card_auctions_request( 'POST', '/woo/events', wp_json_encode( $event ), array( 'Content-Type' => 'application/json' ) );
	return 200 === wp_remote_retrieve_response_code( $answer ) ? json_decode( wp_remote_retrieve_body( $answer ), true ) : null;
}

/** Sends an event in the background, and again later when the service cannot be reached. */
function card_auctions_queue_event( $event, $attempt = 0 ) {
	if ( card_auctions_connected() ) {
		$delay = $attempt ? min( 6 * HOUR_IN_SECONDS, 60 * pow( 2, $attempt ) ) : 0;
		as_schedule_single_action( time() + $delay, 'card_auctions_event', array( $event, $attempt ), 'card-auctions' );
	}
}
add_action( 'card_auctions_event', function ( $event, $attempt ) {
	if ( null === card_auctions_send_event( $event ) && $attempt < 10 ) {
		card_auctions_queue_event( $event, $attempt + 1 );
	}
}, 10, 2 );

/** "gid://woo/Product/12" -> 12 */
function card_auctions_number( $id ) {
	return preg_match( '~^gid://woo/\w+/(\d+)$~', (string) $id, $match ) ? (int) $match[1] : 0;
}
