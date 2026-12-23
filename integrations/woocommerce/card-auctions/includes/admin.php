<?php
/** WooCommerce > Auctions. The service sends what to show; every change goes back to it. */
defined( 'ABSPATH' ) || exit;

add_action( 'admin_menu', function () {
	add_submenu_page( 'woocommerce', __( 'Auctions', 'card-auctions' ), __( 'Auctions', 'card-auctions' ), 'manage_woocommerce', 'card-auctions', 'card_auctions_admin_page' );
} );

function card_auctions_admin_url( $tab, $more = array() ) {
	return add_query_arg( array( 'page' => 'card-auctions', 'tab' => $tab ) + $more, admin_url( 'admin.php' ) );
}

/** Every form posts here, then goes back to its tab with one message. */
add_action( 'admin_post_card_auctions', function () {
	if ( ! current_user_can( 'manage_woocommerce' ) ) {
		wp_die( esc_html__( 'You are not allowed to do this.', 'card-auctions' ), 403 );
	}
	check_admin_referer( 'card_auctions' );
	$fields = array();
	foreach ( wp_unslash( $_POST ) as $name => $value ) { // phpcs:ignore WordPress.Security.ValidatedSanitizedInput -- the service checks every value
		if ( is_string( $value ) && ! in_array( $name, array( 'action', 'tab', '_wpnonce', '_wp_http_referer' ), true ) ) {
			// PHP turns dots in names into underscores, so the forms send "__" for a dot.
			$fields[ str_replace( '__', '.', $name ) ] = $value;
		}
	}
	$tab    = isset( $_POST['tab'] ) ? sanitize_key( $_POST['tab'] ) : 'auctions';
	$intent = isset( $fields['intent'] ) ? $fields['intent'] : '';
	$result = 'connect' === $intent ? card_auctions_connect( $fields ) : card_auctions_admin_call( 'POST', $intent === 'create' ? card_auctions_with_product( $fields ) : $fields );
	set_transient( 'card_auctions_result_' . get_current_user_id(), $result + array( 'fields' => array(), 'sent' => empty( $result['ok'] ) ? $fields : array() ), 60 );
	wp_safe_redirect( card_auctions_admin_url( $tab, 'create' === $intent && empty( $result['ok'] ) ? array( 'new' => 1 ) : array() ) );
	exit;
} );

/** The connection key is only kept once the service has accepted it. */
function card_auctions_connect( $fields ) {
	$old = get_option( 'card_auctions', array() );
	$app = untrailingslashit( esc_url_raw( trim( $fields['app'] ), array( 'https', 'http' ) ) );
	$key = trim( $fields['key'] ) ? trim( $fields['key'] ) : ( isset( $old['key'] ) ? $old['key'] : '' );
	update_option( 'card_auctions', array( 'app' => $app, 'key' => $key ), true );
	$result = card_auctions_admin_call( 'POST', array( 'intent' => 'connect', 'currency' => get_woocommerce_currency(), 'timezone' => wp_timezone_string() ) );
	$data   = $result['ok'] ? card_auctions_admin_call( 'GET' ) : $result;
	if ( ! $data['ok'] ) {
		update_option( 'card_auctions', $old, true );
		return $data;
	}
	update_option( 'card_auctions', array( 'app' => $app, 'key' => $key, 'engine' => $data['engineUrl'], 'shop' => $data['shop']['domain'] ), true );
	return $result;
}

function card_auctions_with_product( $fields ) {
	$product = wc_get_product( isset( $fields['productId'] ) ? absint( $fields['productId'] ) : 0 );
	if ( ! $product || ! $product->is_type( 'simple' ) ) {
		return array( 'productId' => '' ) + $fields;
	}
	return array(
		'productId' => (string) $product->get_id(),
		'title'     => html_entity_decode( wp_strip_all_tags( $product->get_name() ), ENT_QUOTES ),
		'handle'    => $product->get_slug(),
		'imageUrl'  => $product->get_image_id() ? wp_get_attachment_image_url( $product->get_image_id(), 'large' ) : '',
	) + $fields;
}

function card_auctions_form_start( $tab, $intent, $class = '' ) {
	echo '<form method="post" class="' . esc_attr( $class ) . '" action="' . esc_url( admin_url( 'admin-post.php' ) ) . '"><input type="hidden" name="action" value="card_auctions"><input type="hidden" name="tab" value="' . esc_attr( $tab ) . '"><input type="hidden" name="intent" value="' . esc_attr( $intent ) . '">';
	wp_nonce_field( 'card_auctions' );
}
function card_auctions_button_form( $tab, $intent, $id, $label, $confirm = '' ) {
	card_auctions_form_start( $tab, $intent, 'ca-inline' );
	echo '<input type="hidden" name="id" value="' . esc_attr( $id ) . '"><button class="button button-small"' . ( $confirm ? ' onclick="return confirm(' . esc_attr( wp_json_encode( $confirm ) ) . ')"' : '' ) . '>' . esc_html( $label ) . '</button></form>';
}
function card_auctions_table( $heads, $rows, $empty ) {
	if ( ! $rows ) {
		echo '<p>' . esc_html( $empty ) . '</p>';
		return;
	}
	echo '<table class="widefat striped"><thead><tr>';
	foreach ( $heads as $head ) {
		echo '<th scope="col">' . esc_html( $head ) . '</th>';
	}
	echo '</tr></thead><tbody>';
	foreach ( $rows as $cells ) {
		echo '<tr>';
		foreach ( $cells as $cell ) {
			echo '<td>';
			if ( is_callable( $cell ) && ! is_string( $cell ) ) {
				$cell();
			} else {
				echo esc_html( $cell );
			}
			echo '</td>';
		}
		echo '</tr>';
	}
	echo '</tbody></table>';
}

/** Draws one field of a form. `kind` is what the service calls it. */
function card_auctions_field( $field, $error = '' ) {
	$name = str_replace( '.', '__', $field['path'] );
	$id   = 'ca-' . $name;
	echo '<tr><th scope="row"><label for="' . esc_attr( $id ) . '">' . esc_html( $field['label'] ) . '</label></th><td>';
	if ( 'bool' === $field['kind'] ) {
		echo '<input type="checkbox" id="' . esc_attr( $id ) . '" name="' . esc_attr( $name ) . '" value="on"' . checked( ! empty( $field['value'] ), true, false ) . '>';
	} elseif ( 'longText' === $field['kind'] ) {
		echo '<textarea class="large-text" rows="5" id="' . esc_attr( $id ) . '" name="' . esc_attr( $name ) . '">' . esc_textarea( $field['value'] ) . '</textarea>';
	} else {
		$type = in_array( $field['kind'], array( 'date', 'time' ), true ) ? $field['kind'] : 'text';
		echo '<input type="' . esc_attr( $type ) . '" class="regular-text" id="' . esc_attr( $id ) . '" name="' . esc_attr( $name ) . '" value="' . esc_attr( $field['value'] ) . '">';
	}
	if ( ! empty( $field['suffix'] ) ) {
		echo ' ' . esc_html( $field['suffix'] );
	} elseif ( 'money' === $field['kind'] ) {
		echo ' ' . esc_html( get_woocommerce_currency() );
	}
	if ( $error ) {
		echo '<p class="ca-error">' . esc_html( $error ) . '</p>';
	}
	if ( ! empty( $field['details'] ) ) {
		echo '<p class="description">' . esc_html( $field['details'] ) . '</p>';
	}
	echo '</td></tr>';
}

function card_auctions_admin_page() {
	$tabs   = array( 'auctions' => __( 'Auctions', 'card-auctions' ), 'invoices' => __( 'Invoices', 'card-auctions' ), 'bidders' => __( 'Bidders', 'card-auctions' ), 'settings' => __( 'Settings', 'card-auctions' ), 'connection' => __( 'Connection', 'card-auctions' ) );
	$tab    = isset( $_GET['tab'] ) ? sanitize_key( $_GET['tab'] ) : 'auctions'; // phpcs:ignore WordPress.Security.NonceVerification
	$tab    = isset( $tabs[ $tab ] ) ? $tab : 'auctions';
	$notice = 'card_auctions_result_' . get_current_user_id();
	$result = get_transient( $notice );
	delete_transient( $notice );
	$data = card_auctions_connected() ? card_auctions_admin_call( 'GET' ) : null;
	if ( ! $data || ! $data['ok'] ) {
		$tab = 'connection';
	}
	echo '<style>.ca-inline{display:inline-block;margin:0 4px 4px 0}.ca-error{color:#b32d2e}</style><div class="wrap"><h1>' . esc_html__( 'Auctions', 'card-auctions' ) . '</h1><nav class="nav-tab-wrapper">';
	foreach ( $tabs as $key => $label ) {
		echo '<a class="nav-tab' . ( $key === $tab ? ' nav-tab-active' : '' ) . '" href="' . esc_url( card_auctions_admin_url( $key ) ) . '">' . esc_html( $label ) . '</a>';
	}
	echo '</nav>';
	if ( $result && ! empty( $result['message'] ) ) {
		echo '<div class="notice notice-' . ( $result['ok'] ? 'success' : 'error' ) . '"><p>' . esc_html( $result['message'] ) . '</p></div>';
	} elseif ( $data && ! $data['ok'] ) {
		echo '<div class="notice notice-error"><p>' . esc_html( $data['message'] ) . '</p></div>';
	}
	call_user_func( 'card_auctions_tab_' . $tab, $data, $result ? $result : array( 'fields' => array(), 'sent' => array() ) );
	echo '</div>';
}

function card_auctions_tab_connection() {
	echo '<p>' . esc_html__( 'Enter the address and the key that Card Auctions gave you.', 'card-auctions' ) . '</p>';
	card_auctions_form_start( 'connection', 'connect' );
	echo '<table class="form-table">';
	card_auctions_field( array( 'path' => 'app', 'label' => __( 'Service address', 'card-auctions' ), 'kind' => 'text', 'value' => card_auctions_option( 'app' ) ) );
	card_auctions_field( array( 'path' => 'key', 'label' => __( 'Connection key', 'card-auctions' ), 'kind' => 'text', 'value' => '', 'details' => card_auctions_option( 'key' ) ? __( 'Connected. Leave empty to keep the stored key.', 'card-auctions' ) : '' ) );
	echo '</table>';
	submit_button( __( 'Connect', 'card-auctions' ) );
	echo '</form><p>' . esc_html__( 'Your store needs "pretty" permalinks (Settings, Permalinks), and customers need an account to bid.', 'card-auctions' ) . '</p>';
}

function card_auctions_tab_auctions( $data, $result ) {
	if ( isset( $_GET['new'] ) ) { // phpcs:ignore WordPress.Security.NonceVerification
		card_auctions_new_form( $data, $result );
		return;
	}
	$limit = $data['usage']['limit'];
	echo '<p><a class="button button-primary" href="' . esc_url( card_auctions_admin_url( 'auctions', array( 'new' => 1 ) ) ) . '">' . esc_html__( 'New auction', 'card-auctions' ) . '</a> ';
	/* translators: 1: number used, 2: limit */
	echo null === $limit ? '' : esc_html( sprintf( __( '%1$d of %2$d auctions used this month.', 'card-auctions' ), $data['usage']['used'], $limit ) );
	echo '</p>';
	if ( $data['offers'] ) {
		echo '<h2>' . esc_html__( 'Offers waiting for your answer', 'card-auctions' ) . '</h2>';
		card_auctions_table( array( 'Lot', 'Offer', 'Bidder', 'Sent', '' ), array_map( function ( $o ) {
			return array( $o['title'], $o['amount'], $o['bidder'], $o['at'], function () use ( $o ) {
				card_auctions_button_form( 'auctions', 'accept', $o['id'], __( 'Accept', 'card-auctions' ), __( 'Sell the lot to this bidder?', 'card-auctions' ) );
				card_auctions_button_form( 'auctions', 'decline', $o['id'], __( 'Decline', 'card-auctions' ) );
			} );
		}, $data['offers'] ), '' );
	}
	echo '<h2>' . esc_html__( 'All auctions', 'card-auctions' ) . '</h2>';
	card_auctions_table( array( 'Lot', 'Kind', 'Status', 'Price', 'Bids', 'Starts', 'Ends', '' ), array_map( function ( $a ) {
		return array( function () use ( $a ) {
			$link = $a['productId'] ? get_permalink( $a['productId'] ) : '';
			echo $link ? '<a href="' . esc_url( $link ) . '">' . esc_html( $a['title'] ) . '</a>' : esc_html( $a['title'] );
			echo $a['test'] ? ' (' . esc_html__( 'test', 'card-auctions' ) . ')' : '';
		}, $a['format'], $a['status'], $a['price'], (string) $a['bids'], $a['starts'], $a['ends'], function () use ( $a ) {
			if ( in_array( 'extend', $a['actions'], true ) ) {
				card_auctions_form_start( 'auctions', 'extend', 'ca-inline' );
				echo '<input type="hidden" name="id" value="' . esc_attr( $a['id'] ) . '"><input type="date" name="endsDate" aria-label="' . esc_attr__( 'New end date', 'card-auctions' ) . '" required><input type="time" name="endsTime" aria-label="' . esc_attr__( 'New end time', 'card-auctions' ) . '" required><button class="button button-small">' . esc_html__( 'Extend', 'card-auctions' ) . '</button></form>';
			}
			if ( in_array( 'cancel', $a['actions'], true ) ) {
				card_auctions_button_form( 'auctions', 'cancel', $a['id'], __( 'Cancel', 'card-auctions' ), __( 'Cancel this auction? Bidders are told by email.', 'card-auctions' ) );
			}
			if ( in_array( 'relist', $a['actions'], true ) ) {
				card_auctions_button_form( 'auctions', 'relist', $a['id'], __( 'List again', 'card-auctions' ) );
			}
		} );
	}, $data['auctions'] ), __( 'No auctions yet.', 'card-auctions' ) );
}

function card_auctions_new_form( $data, $result ) {
	$sent  = isset( $result['sent'] ) ? $result['sent'] : array();
	$value = function ( $name, $fallback = '' ) use ( $sent ) {
		return isset( $sent[ $name ] ) ? $sent[ $name ] : $fallback;
	};
	echo '<h2>' . esc_html__( 'New auction', 'card-auctions' ) . '</h2>';
	card_auctions_form_start( 'auctions', 'create' );
	echo '<table class="form-table"><tr><th scope="row"><label for="ca-product">' . esc_html__( 'Product', 'card-auctions' ) . '</label></th><td><select id="ca-product" name="productId" class="wc-product-search" style="width:350px" data-placeholder="' . esc_attr__( 'Search for a product', 'card-auctions' ) . '" data-action="woocommerce_json_search_products" data-exclude_type="variable,grouped,external">';
	$chosen = wc_get_product( absint( $value( 'productId' ) ) );
	if ( $chosen ) {
		echo '<option value="' . esc_attr( $chosen->get_id() ) . '" selected>' . esc_html( $chosen->get_name() ) . '</option>';
	}
	echo '</select><p class="description">' . esc_html__( 'A simple product. It cannot be bought the normal way until the auction is over.', 'card-auctions' ) . '</p></td></tr>';
	echo '<tr><th scope="row"><label for="ca-format">' . esc_html__( 'Kind', 'card-auctions' ) . '</label></th><td><select id="ca-format" name="format">';
	foreach ( $data['formats'] as $format ) {
		echo '<option value="' . esc_attr( $format['value'] ) . '"' . selected( $value( 'format', 'ENGLISH' ), $format['value'], false ) . '>' . esc_html( $format['label'] . ': ' . $format['about'] ) . '</option>';
	}
	echo '</select></td></tr>';
	$zone   = sprintf( /* translators: %s: time zone */ __( 'Time zone: %s', 'card-auctions' ), $data['shop']['timezone'] );
	$fields = array(
		array( 'startsDate', __( 'Start date', 'card-auctions' ), 'date', $data['defaults']['starts']['date'], $zone ),
		array( 'startsTime', __( 'Start time', 'card-auctions' ), 'time', $data['defaults']['starts']['time'], '' ),
		array( 'endsDate', __( 'End date', 'card-auctions' ), 'date', $data['defaults']['ends']['date'], '' ),
		array( 'endsTime', __( 'End time', 'card-auctions' ), 'time', $data['defaults']['ends']['time'], '' ),
		array( 'startPrice', __( 'Starting price', 'card-auctions' ), 'money', '', '' ),
		array( 'reservePrice', __( 'Reserve, or lowest price', 'card-auctions' ), 'money', '', __( 'Optional. For a falling price: the lowest it may go. For offers: accepted automatically from this amount.', 'card-auctions' ) ),
		array( 'buyNowPrice', __( 'Buy it now price', 'card-auctions' ), 'money', '', __( 'Optional. For open bids and offers.', 'card-auctions' ) ),
		array( 'dropAmount', __( 'Falling price: drop by', 'card-auctions' ), 'money', '', '' ),
		array( 'dropEveryMin', __( 'Falling price: drop every', 'card-auctions' ), 'text', '60', '' ),
		array( 'grader', __( 'Grader', 'card-auctions' ), 'text', '', 'PSA, BGS, CGC, SGC, Other' ),
		array( 'grade', __( 'Grade', 'card-auctions' ), 'text', '', '' ),
		array( 'certNumber', __( 'Cert number', 'card-auctions' ), 'text', '', '' ),
		array( 'condition', __( 'Condition', 'card-auctions' ), 'text', '', '' ),
		array( 'year', __( 'Year', 'card-auctions' ), 'text', '', '' ),
		array( 'setName', __( 'Set', 'card-auctions' ), 'text', '', '' ),
		array( 'cardNumber', __( 'Card number', 'card-auctions' ), 'text', '', '' ),
		array( 'requiresApproval', __( 'Only approved bidders', 'card-auctions' ), 'bool', '', '' ),
		array( 'isTest', __( 'Test auction', 'card-auctions' ), 'bool', '', __( 'Does not count against your plan.', 'card-auctions' ) ),
	);
	foreach ( $fields as $f ) {
		card_auctions_field(
			array( 'path' => $f[0], 'label' => $f[1], 'kind' => $f[2], 'value' => $value( $f[0], $f[3] ), 'details' => $f[4], 'suffix' => 'dropEveryMin' === $f[0] ? __( 'minutes', 'card-auctions' ) : '' ),
			isset( $result['fields'][ $f[0] ] ) ? $result['fields'][ $f[0] ] : ''
		);
	}
	echo '</table>';
	submit_button( __( 'Schedule auction', 'card-auctions' ) );
	echo '</form>';
}

function card_auctions_tab_invoices( $data ) {
	card_auctions_table( array( 'Order', 'Bidder', 'Lots', 'Total', 'Status', 'Pay by' ), array_map( function ( $s ) {
		return array( function () use ( $s ) {
			$order = $s['orderId'] ? wc_get_order( $s['orderId'] ) : null;
			echo $order ? '<a href="' . esc_url( $order->get_edit_order_url() ) . '">#' . esc_html( $order->get_order_number() ) . '</a>' : '';
		}, $s['bidder'], $s['lots'], $s['total'], ucfirst( strtolower( $s['status'] ) ), (string) $s['due'] );
	}, $data['invoices'] ), __( 'No invoices yet.', 'card-auctions' ) );
}

function card_auctions_tab_bidders( $data ) {
	card_auctions_table( array( 'Public name', 'Customer', 'Strikes', 'Status', '' ), array_map( function ( $b ) {
		return array( $b['handle'], function () use ( $b ) {
			$user = $b['customerId'] ? get_userdata( $b['customerId'] ) : null;
			echo $user ? '<a href="' . esc_url( get_edit_user_link( $user->ID ) ) . '">' . esc_html( $user->display_name ) . '</a>' : '';
		}, (string) $b['strikes'], 'BLOCKED' === $b['status'] ? __( 'Blocked', 'card-auctions' ) : __( 'Can bid', 'card-auctions' ), function () use ( $b ) {
			if ( 'BLOCKED' === $b['status'] ) {
				card_auctions_button_form( 'bidders', 'unblock', $b['id'], __( 'Unblock', 'card-auctions' ) );
			} else {
				card_auctions_button_form( 'bidders', 'block', $b['id'], __( 'Block', 'card-auctions' ), __( 'Stop this customer from bidding?', 'card-auctions' ) );
			}
			if ( ! $b['highValue'] ) {
				card_auctions_button_form( 'bidders', 'approve', $b['id'], __( 'Approve for high-value lots', 'card-auctions' ) );
			}
		} );
	}, $data['bidders'] ), __( 'Nobody has bid yet.', 'card-auctions' ) );
}

function card_auctions_tab_settings( $data, $result ) {
	card_auctions_form_start( 'settings', 'settings' );
	foreach ( $data['settings'] as $group ) {
		echo '<h2>' . esc_html( $group['heading'] ) . '</h2>' . ( empty( $group['intro'] ) ? '' : '<p>' . esc_html( $group['intro'] ) . '</p>' ) . '<table class="form-table">';
		foreach ( $group['fields'] as $field ) {
			if ( ! empty( $result['sent'] ) ) {
				$field['value'] = isset( $result['sent'][ $field['path'] ] ) ? $result['sent'][ $field['path'] ] : '';
			}
			card_auctions_field( $field, isset( $result['fields'][ $field['path'] ] ) ? $result['fields'][ $field['path'] ] : '' );
		}
		echo '</table>';
	}
	submit_button( __( 'Save settings', 'card-auctions' ) );
	echo '</form>';
}

add_action( 'admin_enqueue_scripts', function ( $hook ) {
	if ( 'woocommerce_page_card-auctions' === $hook ) {
		wp_enqueue_script( 'wc-enhanced-select' );
		wp_enqueue_style( 'woocommerce_admin_styles' );
	}
} );
