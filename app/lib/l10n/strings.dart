const storeBrandName = 'MIOBOO 妙布';

class Copy {
  Copy(this.locale);
  final String locale;
  String t(String key) => _copy[key]?[locale] ?? _copy[key]?['en'] ?? key;
  static const _copy = {
    'shop': {'en': 'Shop', 'zh': '逛商城', 'es': 'Tienda'},
    'saved': {'en': 'Saved', 'zh': '收藏', 'es': 'Favoritos'},
    'bag': {'en': 'Bag', 'zh': '购物袋', 'es': 'Bolsa'},
    'track': {'en': 'Track order', 'zh': '查订单', 'es': 'Seguimiento'},
    'recoverCheckout': {
      'en': 'Find my recent request',
      'zh': '找回最近的订单需求',
      'es': 'Encontrar mi solicitud reciente',
    },
    'recoverHint': {
      'en': 'Enter the email used at checkout to find the saved request and its number.',
      'zh': '输入下单时使用的邮箱，即可查询已保存的需求和订单号。',
      'es': 'Escribe el correo que usaste al finalizar para encontrar la solicitud y su número.',
    },
    'recoveringCheckout': {'en': 'Checking…', 'zh': '正在查询…', 'es': 'Consultando…'},
    'invalidEmail': {
      'en': 'Enter a valid email address.',
      'zh': '请输入有效邮箱。',
      'es': 'Escribe un correo válido.',
    },
    'recoveryNotFound': {
      'en': 'No saved request matched. Check the email or retry with the same checkout details.',
      'zh': '未找到匹配的订单需求。请核对邮箱，或返回后使用原下单资料重试。',
      'es': 'No encontramos una solicitud. Revisa el correo o vuelve a intentarlo con los mismos datos.',
    },
    'recoveryUnavailable': {
      'en': 'We could not check the previous request. Try again in a moment.',
      'zh': '暂时无法查询上次的订单需求，请稍后重试。',
      'es': 'No se pudo consultar la solicitud anterior. Vuelve a intentarlo en breve.',
    },
    'recoveryFound': {
      'en': 'Your saved request was found.',
      'zh': '已找回保存的订单需求。',
      'es': 'Encontramos tu solicitud guardada.',
    },
    'search': {
      'en': 'Search interesting finds',
      'zh': '搜索你的心头好',
      'es': 'Buscar productos',
    },
    'all': {'en': 'All finds', 'zh': '全部好物', 'es': 'Todo'},
    'home': {'en': 'Home & living', 'zh': '居家生活', 'es': 'Hogar'},
    'tech': {'en': 'Tech & gadgets', 'zh': '数码科技', 'es': 'Tecnología'},
    'wear': {'en': 'Style & everyday', 'zh': '穿搭日用', 'es': 'Estilo'},
    'heading': {
      'en': 'Little things. Great finds.',
      'zh': '生活有趣，妙布相伴。',
      'es': 'Pequeñas cosas. Grandes hallazgos.',
    },
    'curated': {
      'en': 'Curated finds from Asia, delivered to you.',
      'zh': '来自亚洲的精选好物，送到你身边。',
      'es': 'Hallazgos de Asia, enviados a tu puerta.',
    },
    'add': {'en': 'Add to bag', 'zh': '加入购物袋', 'es': 'Añadir a la bolsa'},
    'added': {
      'en': 'Added to your bag',
      'zh': '已加入购物袋',
      'es': 'Añadido a tu bolsa',
    },
    'sold': {'en': 'Out of stock', 'zh': '暂时缺货', 'es': 'Agotado'},
    'empty': {
      'en': 'Nothing here yet',
      'zh': '这里还空着呢',
      'es': 'Todavía no hay nada',
    },
    'browse': {
      'en': 'Discover something good',
      'zh': '去发现好物',
      'es': 'Descubrir productos',
    },
    'retry': {'en': 'Try again', 'zh': '重试', 'es': 'Reintentar'},
    'unavailable': {
      'en': 'The store is unavailable',
      'zh': '商城暂时无法连接',
      'es': 'Tienda no disponible',
    },
    'loadingCatalog': {
      'en': 'Loading current products…',
      'zh': '正在加载最新商品…',
      'es': 'Cargando productos actuales…',
    },
    'unavailableBody': {
      'en': 'We could not check current prices and stock. Check your connection and try again.',
      'zh': '暂时无法确认最新价格和库存，请检查网络后重试。',
      'es': 'No pudimos consultar precios y existencias actuales. Revisa tu conexión e inténtalo de nuevo.',
    },
    'catalogEmpty': {
      'en': 'No products available right now',
      'zh': '目前暂无在售商品',
      'es': 'No hay productos disponibles ahora',
    },
    'catalogEmptyBody': {
      'en': 'Please check again later. No items have been added to your bag.',
      'zh': '请稍后再来看看。当前没有商品加入购物袋。',
      'es': 'Vuelve a consultar más tarde. No se han añadido productos a tu bolsa.',
    },
    'productUnavailable': {
      'en': 'This product is no longer available',
      'zh': '这件商品目前不可售',
      'es': 'Este producto ya no está disponible',
    },
    'subtotal': {'en': 'Subtotal', 'zh': '商品小计', 'es': 'Subtotal'},
    'shippingLoading': {
      'en': 'Checking shipping options…',
      'zh': '正在查询配送方式…',
      'es': 'Consultando opciones de envío…',
    },
    'shippingUnavailable': {
      'en': 'Shipping options could not be checked. Please try again.',
      'zh': '暂时无法查询配送方式，请重试。',
      'es': 'No pudimos consultar el envío. Vuelve a intentarlo.',
    },
    'shippingNoRoutes': {
      'en': 'No shipping options are available for this destination.',
      'zh': '目前没有可配送至该国家的方式。',
      'es': 'No hay opciones de envío para este destino.',
    },
    'shippingChanged': {
      'en':
          'Your bag or destination changed. Check the updated shipping quote.',
      'zh': '购物袋或配送国家已变化，请确认更新后的运费。',
      'es': 'La bolsa o el destino cambió. Revisa el envío actualizado.',
    },
    'days': {'en': 'days', 'zh': '天', 'es': 'días'},
    'shipping': {'en': 'Shipping', 'zh': '运费', 'es': 'Envío'},
    'total': {'en': 'Total', 'zh': '总计', 'es': 'Total'},
    'taxes': {
      'en': 'Taxes and duties',
      'zh': '税费与关税',
      'es': 'Impuestos y aranceles',
    },
    'taxNotEstimated': {
      'en': 'Not estimated; excluded from this draft total',
      'zh': '尚未估算，未包含在草稿总额中',
      'es': 'Sin estimar; no incluidos en el total del borrador',
    },
    'checkout': {'en': 'Continue to checkout', 'zh': '填写订单', 'es': 'Continuar'},
    'delivery': {
      'en': 'Delivery details',
      'zh': '收货信息',
      'es': 'Datos de envío',
    },
    'email': {'en': 'Email', 'zh': '邮箱', 'es': 'Correo electrónico'},
    'firstName': {'en': 'First name', 'zh': '名字', 'es': 'Nombre'},
    'lastName': {'en': 'Last name', 'zh': '姓氏', 'es': 'Apellidos'},
    'address': {'en': 'Street address', 'zh': '街道地址', 'es': 'Dirección'},
    'apartment': {
      'en': 'Apartment (optional)',
      'zh': '公寓 / 门牌（选填）',
      'es': 'Apartamento (opcional)',
    },
    'city': {'en': 'City', 'zh': '城市', 'es': 'Ciudad'},
    'region': {
      'en': 'State / region (optional)',
      'zh': '州 / 地区（选填）',
      'es': 'Estado / región (opcional)',
    },
    'postal': {'en': 'Postal code', 'zh': '邮政编码', 'es': 'Código postal'},
    'phone': {'en': 'Phone number', 'zh': '联系电话', 'es': 'Teléfono'},
    'country': {'en': 'Deliver to', 'zh': '配送国家', 'es': 'Enviar a'},
    'standard': {'en': 'Standard', 'zh': '标准配送', 'es': 'Estándar'},
    'express': {'en': 'Express', 'zh': '快速配送', 'es': 'Exprés'},
    'priority': {'en': 'Priority', 'zh': '优先配送', 'es': 'Prioritario'},
    'required': {
      'en': 'Please check this field',
      'zh': '请检查填写内容',
      'es': 'Revisa este campo',
    },
    'saveOrder': {
      'en': 'Save order · no payment',
      'zh': '保存订单 · 暂不付款',
      'es': 'Guardar pedido · sin pago',
    },
    'paymentNotice': {
      'en': 'Online payment is not open yet. This is an unpaid draft: no charge, stock reservation or shipping. Prices and availability must be confirmed before payment.',
      'zh': '在线支付尚未开放。保存的是未付款草稿，不扣款、不锁库存、不启动发货；付款前须重新确认价格和库存。',
      'es': 'El pago aún no está disponible. Es un borrador sin pagar: sin cargos, reserva de existencias ni envío. El precio y la disponibilidad deben confirmarse antes de pagar.',
    },
    'pending': {
      'en': 'Order saved · payment pending',
      'zh': '订单已保存 · 待付款',
      'es': 'Pedido guardado · pago pendiente',
    },
    'number': {'en': 'Order number', 'zh': '订单号', 'es': 'Número de pedido'},
    'lookup': {'en': 'Find my order', 'zh': '查询订单', 'es': 'Buscar pedido'},
    'lookupHint': {
      'en': 'Use the order number and email you entered at checkout.',
      'zh': '填写订单号和下单时使用的邮箱。',
      'es': 'Usa el número y el correo del pedido.',
    },
    'save': {'en': 'Save item', 'zh': '收藏商品', 'es': 'Guardar producto'},
    'unsave': {
      'en': 'Remove saved item',
      'zh': '取消收藏',
      'es': 'Quitar favorito',
    },
    'remove': {'en': 'Remove item', 'zh': '移除商品', 'es': 'Quitar producto'},
    'decrease': {
      'en': 'Decrease quantity',
      'zh': '减少数量',
      'es': 'Reducir cantidad',
    },
    'increase': {
      'en': 'Increase quantity',
      'zh': '增加数量',
      'es': 'Aumentar cantidad',
    },
    'language': {'en': 'Language', 'zh': '语言', 'es': 'Idioma'},
    'back': {'en': 'Back', 'zh': '返回', 'es': 'Volver'},
    'payment_pending': {
      'en': 'Awaiting payment',
      'zh': '等待付款',
      'es': 'Pendiente de pago',
    },
    'purchase': {
      'en': 'Preparing your order',
      'zh': '采购准备中',
      'es': 'Preparando pedido',
    },
    'packing': {'en': 'Packing', 'zh': '打包中', 'es': 'Empaquetando'},
    'handoff': {
      'en': 'Handed to carrier',
      'zh': '已交接承运商',
      'es': 'Entregado al transportista',
    },
    'transit': {'en': 'On the way', 'zh': '运输途中', 'es': 'En tránsito'},
    'delivered': {'en': 'Delivered', 'zh': '已送达', 'es': 'Entregado'},
  };
}
