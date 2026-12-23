<?php
/** What the service asks of the store (orders, customers), and what the store tells the service. */
defined( 'ABSPATH' ) || exit;

add_action( 'rest_api_init', function () {
	register_rest_route( 'card-auctions/v1', '/call', array(
		'methods'             => 'POST',
		'callback'            => 'card_auctions_answer_call',
		'permission_callback' => 'card_auctions_is_signed',
	) );
} );

/** The header is "t=<time>,v1=<HMAC-SHA256 of time.body>". Requests older than five minutes do not count. */
function card_auctions_is_signed( WP_REST_Request $request ) {
	$key = card_auctions_option( 'key' );
	if ( ! $key || ! preg_match( '/^t=(\d+),v1=([0-9a-f]{64})$/', (string) $request->get_header( 'card_auctions_signature' ), $match ) ) {
		return false;
	}
	return abs( time() - (int) $match[1] ) <= 300
		&& hash_equals( hash_hmac( 'sha256', $match[1] . '.' . $request->get_body(), $key ), $match[2] );
}

function card_auctions_answer_call( WP_REST_Request $request ) {
	$call  = json_decode( $request->get_body(), true );
	$calls = array(
		'shopInfo'    => 'card_auctions_shop_info',
		'customer'    => 'card_auctions_customer',
		'setLotState' => 'card_auctions_set_lot_state',
		'publish'     => 'card_auctions_publish',
		'findOrder'   => 'card_auctions_find_order',
		'createOrder' => 'card_auctions_create_order',
		'orderStatus' => 'card_auctions_order_status',
		'sendInvoice' => 'card_auctions_send_invoice',
		'cancelOrder' => 'card_auctions_cancel_order',
	);
	if ( ! isset( $call['method'], $calls[ $call['method'] ] ) ) {
		return new WP_Error( 'unknown_method', 'Unknown method', array( 'status' => 400 ) );
	}
	$result = call_user_func( $calls[ $call['method'] ], isset( $call['args'] ) ? $call['args'] : array() );
	return is_wp_error( $result ) ? $result : rest_ensure_response( array( 'result' => $result ) );
}

function card_auctions_shop_info() {
	return array(
		'name'  => wp_specialchars_decode( get_bloginfo( 'name' ), ENT_QUOTES ),
		'email' => get_option( 'woocommerce_email_from_address' ) ? get_option( 'woocommerce_email_from_address' ) : get_option( 'admin_email' ),
		'url'   => home_url(),
	);
}

function card_auctions_customer( $args ) {
	$user = get_userdata( card_auctions_number( $args['id'] ) );
	return $user ? array( 'firstName' => $user->first_name ? $user->first_name : null, 'email' => $user->user_email ) : null;
}

/** The state decides whether the product can be bought the normal way; see card_auctions_blocks_sale(). */
function card_auctions_set_lot_state( $args ) {
	$id = card_auctions_number( $args['productId'] );
	if ( ! wc_get_product( $id ) ) {
		return null;
	}
	if ( empty( $args['state'] ) ) {
		delete_post_meta( $id, '_card_auction' );
	} else {
		update_post_meta( $id, '_card_auction', $args['state'] );
	}
	if ( ! empty( $args['details'] ) ) {
		update_post_meta( $id, '_card_auction_facts', array_map( 'sanitize_text_field', $args['details'] ) );
	}
	wc_delete_product_transients( $id );
	return null;
}

function card_auctions_publish( $args ) {
	$product = wc_get_product( card_auctions_number( $args['productId'] ) );
	if ( $product && 'publish' !== $product->get_status() ) {
		$product->set_status( 'publish' );
		$product->save();
	}
	return null;
}

function card_auctions_describe_order( $order ) {
	return array(
		'id'         => 'gid://woo/Order/' . $order->get_id(),
		'name'       => '#' . $order->get_order_number(),
		'invoiceUrl' => $order->get_checkout_payment_url(),
	);
}

function card_auctions_find_order( $args ) {
	$orders = wc_get_orders( array(
		'limit'      => 1,
		'status'     => array( 'pending', 'on-hold', 'failed', 'processing', 'completed' ),
		'meta_key'   => '_auction_settlement', // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_key
		'meta_value' => $args['settlementId'], // phpcs:ignore WordPress.DB.SlowDBQuery.slow_db_query_meta_value
	) );
	return $orders ? card_auctions_describe_order( $orders[0] ) : null;
}

function card_auctions_create_order( $args ) {
	$customer_id = card_auctions_number( $args['customerId'] );
	$customer    = new WC_Customer( $customer_id );
	if ( ! $customer->get_id() ) {
		return new WP_Error( 'no_customer', 'The customer no longer exists', array( 'status' => 409 ) );
	}
	$order = new WC_Order();
	$order->set_customer_id( $customer_id );
	$order->set_currency( $args['currency'] );
	$order->set_created_via( 'card-auctions' );
	$order->set_address( $customer->get_billing(), 'billing' );
	$order->set_address( $customer->get_shipping( 'edit' )['address_1'] ? $customer->get_shipping() : $customer->get_billing(), 'shipping' );
	if ( ! $order->get_billing_email() ) {
		$order->set_billing_email( $customer->get_email() );
	}
	foreach ( $args['lots'] as $lot ) {
		$product = wc_get_product( card_auctions_number( $lot['variantId'] ) );
		if ( ! $product ) {
			return new WP_Error( 'no_product', 'A product no longer exists', array( 'status' => 409 ) );
		}
		// Follows the store's setting for prices with or without tax.
		$net = wc_get_price_excluding_tax( $product, array( 'qty' => 1, 'price' => (float) $lot['price'] ) );
		$order->add_product( $product, 1, array( 'subtotal' => $net, 'total' => $net ) );
	}
	foreach ( $args['fees'] as $line ) {
		$fee = new WC_Order_Item_Fee();
		$fee->set_name( $line['title'] );
		$fee->set_total( $line['amount'] );
		$fee->set_tax_status( $line['taxable'] ? 'taxable' : 'none' );
		$order->add_item( $fee );
	}
	$shipping = new WC_Order_Item_Shipping();
	$shipping->set_method_title( $args['shipping']['title'] );
	$shipping->set_total( $args['shipping']['amount'] );
	$order->add_item( $shipping );
	$order->update_meta_data( '_auction_settlement', $args['settlementId'] );
	$order->calculate_totals();
	$order->set_status( 'pending' );
	$order->save();
	return card_auctions_describe_order( $order );
}

function card_auctions_order_of( $args ) {
	$order = wc_get_order( card_auctions_number( $args['id'] ) );
	return $order && $order->get_meta( '_auction_settlement' ) ? $order : null;
}

function card_auctions_order_status( $args ) {
	$order = card_auctions_order_of( $args );
	if ( ! $order || $order->has_status( array( 'cancelled', 'trash' ) ) ) {
		return null;
	}
	// "On hold" is a bank transfer on its way: it must not lapse by itself.
	$paid = $order->get_date_paid() || $order->has_status( array( 'processing', 'completed', 'on-hold' ) );
	return array( 'status' => $paid ? 'COMPLETED' : 'OPEN', 'orderId' => 'gid://woo/Order/' . $order->get_id() );
}

function card_auctions_send_invoice( $args ) {
	$order = card_auctions_order_of( $args );
	if ( ! $order ) {
		return new WP_Error( 'no_order', 'The order no longer exists', array( 'status' => 409 ) );
	}
	$order->add_order_note( $args['message'], 0, false );
	$message = function () use ( $args ) {
		return $args['message'];
	};
	add_filter( 'woocommerce_email_additional_content_customer_invoice', $message );
	WC()->payment_gateways();
	WC()->shipping();
	WC()->mailer()->customer_invoice( $order );
	remove_filter( 'woocommerce_email_additional_content_customer_invoice', $message );
	return $order->get_checkout_payment_url();
}

function card_auctions_cancel_order( $args ) {
	$order = card_auctions_order_of( $args );
	if ( $order && $order->has_status( array( 'pending', 'failed' ) ) ) {
		$order->update_status( 'cancelled', __( 'The auction invoice was not paid in time.', 'card-auctions' ) );
	}
	return null;
}

/* ---- What the store tells the service ---- */

function card_auctions_order_paid( $order_id ) {
	$order = wc_get_order( $order_id );
	if ( ! $order ) {
		return;
	}
	$products = array();
	foreach ( $order->get_items() as $item ) {
		if ( $item->get_product_id() ) {
			$products[] = $item->get_product_id();
		}
	}
	$settlement = $order->get_meta( '_auction_settlement' );
	// Other orders matter only when they hold a product that is in an auction.
	$known = array_filter( $products, function ( $id ) {
		return get_post_meta( $id, '_card_auction', true );
	} );
	if ( $settlement || $known ) {
		card_auctions_queue_event( array(
			'event'        => 'order.paid',
			'orderId'      => $order->get_id(),
			'orderName'    => $order->get_order_number(),
			'settlementId' => $settlement ? $settlement : null,
			'productIds'   => array_values( array_unique( $products ) ),
		) );
	}
}
add_action( 'woocommerce_order_status_processing', 'card_auctions_order_paid' );
add_action( 'woocommerce_order_status_completed', 'card_auctions_order_paid' );

function card_auctions_order_cancelled( $order_id ) {
	$order = wc_get_order( $order_id );
	if ( $order && $order->get_meta( '_auction_settlement' ) ) {
		card_auctions_queue_event( array( 'event' => 'order.cancelled', 'orderId' => $order->get_id() ) );
	}
}
add_action( 'woocommerce_order_status_cancelled', 'card_auctions_order_cancelled' );
add_action( 'woocommerce_order_status_refunded', 'card_auctions_order_cancelled' );

function card_auctions_product_gone( $post_id ) {
	if ( 'product' === get_post_type( $post_id ) && get_post_meta( $post_id, '_card_auction', true ) ) {
		card_auctions_queue_event( array( 'event' => 'product.deleted', 'productId' => $post_id ) );
	}
}
add_action( 'wp_trash_post', 'card_auctions_product_gone' );
add_action( 'before_delete_post', 'card_auctions_product_gone' );
add_action( 'deleted_user', function ( $user_id ) {
	card_auctions_queue_event( array( 'event' => 'customer.deleted', 'customerId' => $user_id ) );
} );

/* ---- WordPress's own privacy tools ---- */

add_filter( 'wp_privacy_personal_data_exporters', function ( $exporters ) {
	$exporters['card-auctions'] = array(
		'exporter_friendly_name' => 'Card Auctions',
		'callback'               => function ( $email ) {
			$user   = get_user_by( 'email', $email );
			$answer = $user && card_auctions_connected() ? card_auctions_send_event( array( 'event' => 'customer.export', 'customerId' => $user->ID ) ) : null;
			$rows   = array();
			foreach ( isset( $answer['data'] ) ? $answer['data'] : array() as $name => $value ) {
				$rows[] = array( 'name' => $name, 'value' => is_scalar( $value ) ? (string) $value : wp_json_encode( $value ) );
			}
			$items = $rows ? array( array( 'group_id' => 'card-auctions', 'group_label' => 'Card Auctions', 'item_id' => 'bidder-' . $user->ID, 'data' => $rows ) ) : array();
			return array( 'data' => $items, 'done' => true );
		},
	);
	return $exporters;
} );
add_filter( 'wp_privacy_personal_data_erasers', function ( $erasers ) {
	$erasers['card-auctions'] = array(
		'eraser_friendly_name' => 'Card Auctions',
		'callback'             => function ( $email ) {
			$user = get_user_by( 'email', $email );
			$ok   = ! $user || ! card_auctions_connected() || card_auctions_send_event( array( 'event' => 'customer.deleted', 'customerId' => $user->ID ) );
			return array(
				'items_removed'  => $user && $ok,
				'items_retained' => ! $ok,
				'messages'       => $ok ? array() : array( __( 'The auction service did not answer. Run the erasure again.', 'card-auctions' ) ),
				'done'           => true,
			);
		},
	);
	return $erasers;
} );
