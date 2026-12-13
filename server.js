const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const dotenv = require('dotenv');
const { MongoClient } = require('mongodb');

dotenv.config();
dotenv.config({ path: path.join(__dirname, 'atlas-credentials.env') });

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'users.json');
const SECRET_FILE = path.join(DATA_DIR, 'jwt.secret');
const PUBLIC_DIR = path.join(__dirname, 'public');
const TOKEN_TTL = '7d';
const ADMIN_TOKEN_TTL = '1d';
const MONGODB_URI = process.env.MONGODB_URI;
const MONGODB_DB = process.env.MONGODB_DB || 'authspace';
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';
const ORDER_STATUSES = new Set(['new', 'processing', 'shipped', 'completed', 'cancelled']);

let mongoClient = null;
let usersCollection;
let ordersCollection;
let dbConnectPromise = null;

function getMongoClient() {
    if (!MONGODB_URI) {
        throw new Error('Не задана переменная MONGODB_URI (проверьте .env, atlas-credentials.env или настройки хостинга)');
    }
    if (!mongoClient) {
        mongoClient = new MongoClient(MONGODB_URI, {
            serverSelectionTimeoutMS: 10000
        });
    }
    return mongoClient;
}

function loadSecret() {
    if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32) {
        return process.env.JWT_SECRET;
    }
    if (process.env.JWT_SECRET) {
        console.warn('JWT_SECRET is too short; using a generated local secret instead.');
    }
    try {
        if (fs.existsSync(SECRET_FILE)) {
            return fs.readFileSync(SECRET_FILE, 'utf8').trim();
        }
        const secret = crypto.randomBytes(48).toString('hex');
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(SECRET_FILE, secret, { mode: 0o600 });
        return secret;
    } catch (error) {
        console.warn('Не удалось сохранить jwt.secret на диск, используется временный ключ в памяти:', error.message);
        return crypto.randomBytes(48).toString('hex');
    }
}
const JWT_SECRET = loadSecret();

async function migrateLocalUsersIfNeeded() {
    if (!fs.existsSync(DB_FILE)) return;
    if ((await usersCollection.countDocuments()) > 0) return;

    try {
        const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
        if (!Array.isArray(parsed) || parsed.length === 0) return;

        const seedUsers = parsed
            .filter(u => u && typeof u.id === 'string' && typeof u.email === 'string' && typeof u.passwordHash === 'string')
            .map(u => ({
                id: u.id,
                email: normalizeEmail(u.email),
                passwordHash: u.passwordHash,
                createdAt: u.createdAt || new Date().toISOString(),
                balance: typeof u.balance === 'number' ? u.balance : 1000,
                orders: Array.isArray(u.orders) ? u.orders : []
            }));

        if (seedUsers.length > 0) {
            await usersCollection.insertMany(seedUsers);
            console.log(`Перенесено пользователей из data/users.json в MongoDB: ${seedUsers.length}`);
        }
    } catch (error) {
        console.warn('Не удалось перенести data/users.json в MongoDB:', error.message);
    }
}

async function migrateLegacyEmbeddedOrdersIfNeeded() {
    if ((await ordersCollection.countDocuments()) > 0) return;

    const usersWithOrders = await usersCollection.find({ 'orders.0': { $exists: true } }).toArray();
    const legacyOrders = [];

    for (const user of usersWithOrders) {
        for (const order of user.orders || []) {
            if (!order || !order.id) continue;
            legacyOrders.push({
                id: String(order.id),
                userId: user.id,
                userEmail: user.email,
                customer: {
                    name: user.email,
                    phone: 'Не указан',
                    address: 'Не указан',
                    comment: ''
                },
                items: Array.isArray(order.items) ? order.items : [],
                total: Number(order.total) || 0,
                status: 'new',
                createdAt: order.createdAt || new Date().toISOString(),
                updatedAt: order.createdAt || new Date().toISOString()
            });
        }
    }

    if (legacyOrders.length > 0) {
        await ordersCollection.insertMany(legacyOrders, { ordered: false }).catch(() => {});
    }
}

async function connectDatabase() {
    if (usersCollection && ordersCollection) return;
    if (!dbConnectPromise) {
        dbConnectPromise = (async () => {
            const client = getMongoClient();
            await client.connect();
            const db = client.db(MONGODB_DB);
            await db.command({ ping: 1 });
            usersCollection = db.collection('users');
            ordersCollection = db.collection('orders');
            await usersCollection.createIndex({ email: 1 }, { unique: true });
            await usersCollection.createIndex({ id: 1 }, { unique: true });
            await ordersCollection.createIndex({ id: 1 }, { unique: true });
            await ordersCollection.createIndex({ userId: 1, createdAt: -1 });
            await ordersCollection.createIndex({ createdAt: -1 });
            await migrateLocalUsersIfNeeded();
            await migrateLegacyEmbeddedOrdersIfNeeded();
        })().catch(error => {
            dbConnectPromise = null;
            throw error;
        });
    }
    await dbConnectPromise;
}

const PRODUCTS = [
    { id: 1, name: 'Механическая клавиатура', price: 129, oldPrice: 159, icon: '⌨️', image: '/images/product-1.jpg', tag: 'Периферия', rating: 4.9, reviews: 184, badge: 'Хит', delivery: 'Завтра', desc: 'Тихие линейные switches, подсветка, алюминиевый корпус.' },
    { id: 2, name: 'Беспроводная мышь', price: 59, oldPrice: 75, icon: '🖱️', image: '/images/product-2.jpg', tag: 'Периферия', rating: 4.8, reviews: 240, badge: 'Скидка', delivery: 'Завтра', desc: 'Лёгкая, 6 кнопок, до 70 часов работы.' },
    { id: 3, name: 'Монитор 27" 4K', price: 349, oldPrice: 419, icon: '🖥️', image: '/images/product-3.jpg', tag: 'Экраны', rating: 4.9, reviews: 96, badge: 'Хит', delivery: 'Послезавтра', desc: 'IPS-матрица, 60 Гц, USB-C с зарядкой 65 Вт.' },
    { id: 4, name: 'Наушники с шумоподавлением', price: 199, oldPrice: 239, icon: '🎧', image: '/images/product-4.jpg', tag: 'Звук', rating: 4.9, reviews: 312, badge: 'Топ недели', delivery: 'Завтра', desc: 'Активное шумоподавление и 30 часов звука.' },
    { id: 5, name: 'Веб-камера Full HD', price: 49, icon: '📷', image: '/images/product-5.jpg', tag: 'Периферия', rating: 4.7, reviews: 118, delivery: 'Завтра', desc: 'Автофокус, два микрофона, шторка приватности.' },
    { id: 6, name: 'USB-C хаб 7-в-1', price: 39, oldPrice: 49, icon: '🔌', image: '/images/product-6.svg', tag: 'Аксессуары', rating: 4.8, reviews: 175, badge: 'Скидка', delivery: 'Завтра', desc: 'HDMI 4K, SD-карты, три USB-A, зарядка.' },
    { id: 7, name: 'Подставка для ноутбука', price: 35, icon: '💻', image: '/images/product-7.jpg', tag: 'Аксессуары', rating: 4.8, reviews: 87, delivery: 'Завтра', desc: 'Алюминий, 6 углов наклона, складная.' },
    { id: 8, name: 'Настольная лампа', price: 45, oldPrice: 55, icon: '💡', image: '/images/product-8.jpg', tag: 'Свет', rating: 4.9, reviews: 134, badge: 'Скидка', delivery: 'Завтра', desc: 'Регулировка яркости и температуры света.' },
    { id: 9, name: 'Умная колонка Mini', price: 69, oldPrice: 89, icon: '🔊', image: '/images/product-9.svg', tag: 'Звук', rating: 4.9, reviews: 214, badge: 'Хит', delivery: 'Завтра', desc: 'Голосовой помощник, объёмный звук 360° и Bluetooth 5.3.' },
    { id: 10, name: 'PowerBank 20000 мАч', price: 42, oldPrice: 55, icon: '🔋', image: '/images/product-10.svg', tag: 'Аксессуары', rating: 4.8, reviews: 163, badge: 'Скидка', delivery: 'Завтра', desc: 'Быстрая зарядка 22.5 Вт, два USB-A и порт USB-C.' },
    { id: 11, name: 'Игровой коврик XXL', price: 24, icon: '🟦', image: '/images/product-11.svg', tag: 'Периферия', rating: 4.7, reviews: 95, badge: 'Новинка', delivery: 'Завтра', desc: 'Прошитые края, влагостойкая ткань, размер 900×400 мм.' },
    { id: 12, name: 'Студийный USB-микрофон', price: 79, oldPrice: 99, icon: '🎙️', image: '/images/product-12.svg', tag: 'Звук', rating: 4.9, reviews: 142, badge: 'Хит', delivery: 'Завтра', desc: 'Чистый голос для созвонов и стримов, кнопка mute и тренога.' },
    { id: 13, name: 'Внешний SSD 1 ТБ', price: 95, oldPrice: 119, icon: '💾', image: '/images/product-13.svg', tag: 'Аксессуары', rating: 4.9, reviews: 204, badge: 'Хит', delivery: 'Завтра', desc: 'Скорость до 1050 МБ/с, ударопрочный металлический корпус и USB-C.' },
    { id: 14, name: 'Роутер Wi-Fi 6', price: 85, oldPrice: 105, icon: '📡', image: '/images/product-14.svg', tag: 'Сеть', rating: 4.8, reviews: 156, badge: 'Новинка', delivery: 'Завтра', desc: 'Двухдиапазонный AX3000, 4 антенны, стабильный пинг для игр и работы.' },
    { id: 15, name: 'Кронштейн для монитора', price: 54, icon: '🦾', image: '/images/product-15.svg', tag: 'Экраны', rating: 4.8, reviews: 112, badge: 'Скидка', delivery: 'Завтра', desc: 'Газлифт для экранов 17–32", поворот 360° и кабель-канал.' },
    { id: 16, name: 'Эргономичное кресло', price: 269, oldPrice: 329, icon: '🪑', image: '/images/product-16.svg', tag: 'Мебель', rating: 4.9, reviews: 178, badge: 'Топ недели', delivery: 'Послезавтра', desc: 'Поясничная поддержка, 4D-подлокотники и режим качания.' },
    { id: 17, name: 'Беспроводная зарядка 3-в-1', price: 48, oldPrice: 62, icon: '⚡', image: '/images/product-17.svg', tag: 'Аксессуары', rating: 4.8, reviews: 189, badge: 'Скидка', delivery: 'Завтра', desc: 'Одновременная зарядка смартфона, часов и наушников до 15 Вт.' },
    { id: 18, name: 'TWS наушники Pro', price: 89, oldPrice: 115, icon: '🎵', image: '/images/product-18.svg', tag: 'Звук', rating: 4.9, reviews: 276, badge: 'Хит', delivery: 'Завтра', desc: 'Активное шумоподавление, режим прозрачности и 28 часов с кейсом.' },
    { id: 19, name: 'Смарт-часы AMOLED', price: 119, oldPrice: 149, icon: '⌚', image: '/images/product-19.svg', tag: 'Гаджеты', rating: 4.8, reviews: 147, badge: 'Новинка', delivery: 'Завтра', desc: 'Яркий экран 1.43", звонки по Bluetooth, GPS и до 10 дней работы.' },
    { id: 20, name: 'Портативный проектор HD', price: 179, oldPrice: 220, icon: '📽️', image: '/images/product-20.svg', tag: 'Экраны', rating: 4.8, reviews: 92, badge: 'Хит', delivery: 'Послезавтра', desc: 'Картинка до 120 дюймов, встроенный Wi-Fi, автофокус и динамики.' },
    { id: 21, name: 'Кольцевая лампа 30 см', price: 38, icon: '⭕', image: '/images/product-21.svg', tag: 'Свет', rating: 4.7, reviews: 164, badge: 'Скидка', delivery: 'Завтра', desc: 'Штатив в комплекте, 3 режима света и держатель для смартфона.' },
    { id: 22, name: 'Увлажнитель воздуха Mini', price: 29, oldPrice: 39, icon: '💧', image: '/images/product-22.svg', tag: 'Уют', rating: 4.8, reviews: 210, badge: 'Новинка', delivery: 'Завтра', desc: 'Бесшумный ультразвуковой режим, мягкая подсветка и питание от USB.' },
    { id: 23, name: 'Органайзер для кабелей', price: 18, icon: '🧲', image: '/images/product-23.svg', tag: 'Аксессуары', rating: 4.7, reviews: 130, delivery: 'Завтра', desc: 'Магнитные фиксаторы на стол для порядка с проводами зарядки.' },
    { id: 24, name: 'Рюкзак для ноутбука 16"', price: 64, oldPrice: 79, icon: '🎒', image: '/images/product-24.svg', tag: 'Аксессуары', rating: 4.9, reviews: 198, badge: 'Хит', delivery: 'Завтра', desc: 'Влагозащитная ткань, внешний USB-порт и мягкое отделение для техники.' }
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(email) {
    return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

function validateCredentials(email, password) {
    if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
        return 'Введите корректный email';
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 72) {
        return 'Пароль должен содержать от 8 до 72 символов';
    }
    return null;
}

function publicUser(user) {
    return {
        id: user.id,
        email: user.email,
        createdAt: user.createdAt,
        balance: user.balance
    };
}

function publicOrder(order) {
    return {
        id: order.id,
        userId: order.userId,
        userEmail: order.userEmail,
        customer: order.customer,
        items: order.items,
        total: order.total,
        status: order.status || 'new',
        createdAt: order.createdAt,
        updatedAt: order.updatedAt || order.createdAt
    };
}

function validateOrderCustomer(rawCustomer) {
    const name = typeof rawCustomer?.name === 'string' ? rawCustomer.name.trim() : '';
    const phone = typeof rawCustomer?.phone === 'string' ? rawCustomer.phone.trim() : '';
    const address = typeof rawCustomer?.address === 'string' ? rawCustomer.address.trim() : '';
    const comment = typeof rawCustomer?.comment === 'string' ? rawCustomer.comment.trim() : '';
    const deliveryType = rawCustomer?.deliveryType === 'pickup' ? 'pickup' : 'courier';
    const paymentMethod = ['cash', 'card_on_delivery', 'card_online'].includes(rawCustomer?.paymentMethod)
        ? rawCustomer.paymentMethod
        : 'cash';

    if (name.length < 2 || name.length > 80) {
        return { error: 'Укажите ваше имя (от 2 до 80 символов)' };
    }
    if (!/^[+\d()\s-]{5,30}$/.test(phone) || phone.replace(/\D/g, '').length < 5) {
        return { error: 'Укажите корректный номер телефона' };
    }
    if (address.length < 5 || address.length > 250) {
        return { error: 'Укажите адрес или местоположение (от 5 до 250 символов)' };
    }
    if (comment.length > 300) {
        return { error: 'Комментарий не должен превышать 300 символов' };
    }

    return { customer: { name, phone, address, comment, deliveryType, paymentMethod } };
}

function constantTimeEqual(a, b) {
    const hashA = crypto.createHash('sha256').update(String(a)).digest();
    const hashB = crypto.createHash('sha256').update(String(b)).digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

function signToken(user) {
    return jwt.sign({ sub: user.id }, JWT_SECRET, { expiresIn: TOKEN_TTL });
}

function signAdminToken(username) {
    return jwt.sign({ sub: username, role: 'admin' }, JWT_SECRET, { expiresIn: ADMIN_TOKEN_TTL });
}

const DUMMY_HASH = bcrypt.hashSync('dummy-password', 10);

app.use(express.json({ limit: '10kb' }));
app.use(express.static(PUBLIC_DIR, {
    setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-store');
    }
}));

const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Слишком много попыток. Попробуйте позже.' }
});

app.use('/api', async (req, res, next) => {
    if (req.path === '/products' || req.path === '/admin/login' || req.path === '/admin/me') {
        return next();
    }
    try {
        await connectDatabase();
        next();
    } catch (error) {
        next(error);
    }
});

app.get('/api/status', async (req, res, next) => {
    try {
        await getMongoClient().db(MONGODB_DB).command({ ping: 1 });
        res.json({ status: 'ok', message: 'Auth Server работает', db: 'connected' });
    } catch (error) {
        next(error);
    }
});

app.post('/api/register', authLimiter, async (req, res, next) => {
    try {
        const email = normalizeEmail(req.body?.email);
        const password = req.body?.password;
        const validationError = validateCredentials(email, password);

        if (validationError) {
            return res.status(400).json({ error: validationError });
        }

        const existingUser = await usersCollection.findOne({ email });
        if (existingUser) {
            return res.status(409).json({ error: 'Пользователь с таким email уже существует' });
        }

        const user = {
            id: crypto.randomUUID(),
            email,
            passwordHash: await bcrypt.hash(password, 10),
            createdAt: new Date().toISOString(),
            balance: 1000,
            orders: []
        };

        try {
            await usersCollection.insertOne(user);
        } catch (error) {
            if (error?.code === 11000) {
                return res.status(409).json({ error: 'Пользователь с таким email уже существует' });
            }
            throw error;
        }

        res.status(201).json({
            message: 'Регистрация прошла успешно',
            user: publicUser(user),
            token: signToken(user)
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/login', authLimiter, async (req, res, next) => {
    try {
        const email = normalizeEmail(req.body?.email);
        const password = req.body?.password;

        if (!email || typeof password !== 'string') {
            return res.status(400).json({ error: 'Укажите email и пароль' });
        }

        const user = await usersCollection.findOne({ email });
        const passwordMatches = await bcrypt.compare(
            password,
            user ? user.passwordHash : DUMMY_HASH
        );

        if (!user || !passwordMatches) {
            return res.status(401).json({ error: 'Неверный email или пароль' });
        }

        res.json({
            message: 'Вход выполнен успешно',
            user: publicUser(user),
            token: signToken(user)
        });
    } catch (error) {
        next(error);
    }
});

async function requireAuth(req, res, next) {
    const authorization = req.headers.authorization || '';
    const [scheme, token] = authorization.split(' ');

    if (scheme !== 'Bearer' || !token) {
        return res.status(401).json({ error: 'Требуется авторизация' });
    }

    let payload;
    try {
        payload = jwt.verify(token, JWT_SECRET);
    } catch {
        return res.status(401).json({ error: 'Токен недействителен или истёк' });
    }

    try {
        const user = await usersCollection.findOne({ id: payload.sub });
        if (!user) {
            return res.status(401).json({ error: 'Пользователь не найден' });
        }

        req.user = user;
        next();
    } catch (error) {
        next(error);
    }
}

app.get('/api/me', requireAuth, (req, res) => {
    res.json({ user: publicUser(req.user) });
});

app.get('/api/products', (req, res) => res.json({ products: PRODUCTS }));

app.get('/admin', (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'admin.html'));
});

app.get('/api/orders', requireAuth, async (req, res, next) => {
    try {
        const orders = await ordersCollection
            .find({ userId: req.user.id })
            .sort({ createdAt: -1 })
            .toArray();
        res.json({ orders: orders.map(publicOrder) });
    } catch (error) {
        next(error);
    }
});

app.post('/api/orders', requireAuth, async (req, res, next) => {
    try {
        const raw = req.body?.items;
        if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) {
            return res.status(400).json({ error: 'Корзина пуста' });
        }

        const { error: customerError, customer } = validateOrderCustomer(req.body?.customer);
        if (customerError) {
            return res.status(400).json({ error: customerError });
        }

        const merged = new Map();
        for (const row of raw) {
            const product = PRODUCTS.find(p => p.id === row?.id);
            const qty = row?.qty;
            if (!product || !Number.isInteger(qty) || qty < 1 || qty > 10) {
                return res.status(400).json({ error: 'Некорректный состав заказа' });
            }
            const nextQty = (merged.get(product.id)?.qty || 0) + qty;
            if (nextQty > 10) {
                return res.status(400).json({ error: 'Некорректный состав заказа' });
            }
            merged.set(product.id, { id: product.id, name: product.name, price: product.price, qty: nextQty });
        }

        const items = [...merged.values()];
        const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);
        const now = new Date().toISOString();
        const order = {
            id: crypto.randomUUID().slice(0, 8),
            userId: req.user.id,
            userEmail: req.user.email,
            customer,
            items,
            total,
            status: 'new',
            createdAt: now,
            updatedAt: now
        };

        await ordersCollection.insertOne(order);

        res.status(201).json({ order: publicOrder(order), user: publicUser(req.user) });
    } catch (error) {
        next(error);
    }
});

function requireAdmin(req, res, next) {
    const authorization = req.headers.authorization || '';
    const [scheme, token] = authorization.split(' ');

    if (scheme !== 'Bearer' || !token) {
        return res.status(401).json({ error: 'Требуется авторизация администратора' });
    }

    try {
        const payload = jwt.verify(token, JWT_SECRET);
        if (payload.role !== 'admin') {
            return res.status(403).json({ error: 'Доступ запрещён' });
        }
        req.admin = { username: payload.sub };
        next();
    } catch {
        return res.status(401).json({ error: 'Сессия администратора истекла' });
    }
}

app.post('/api/admin/login', authLimiter, (req, res) => {
    const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : '';
    const normalizedUsername = rawUsername === 'админ' ? 'admin' : rawUsername;
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!normalizedUsername || !password) {
        return res.status(400).json({ error: 'Введите логин и пароль администратора' });
    }

    const validUser = constantTimeEqual(normalizedUsername, ADMIN_USERNAME);
    const validPass = constantTimeEqual(password, ADMIN_PASSWORD);

    if (!validUser || !validPass) {
        return res.status(401).json({ error: 'Неверный логин или пароль администратора' });
    }

    res.json({
        message: 'Вход администратора выполнен',
        admin: { username: ADMIN_USERNAME },
        token: signAdminToken(ADMIN_USERNAME)
    });
});

app.get('/api/admin/me', requireAdmin, (req, res) => {
    res.json({ admin: req.admin });
});

app.get('/api/admin/orders', requireAdmin, async (req, res, next) => {
    try {
        const statusFilter = typeof req.query?.status === 'string' ? req.query.status.trim() : '';
        const query = ORDER_STATUSES.has(statusFilter) ? { status: statusFilter } : {};

        const [orders, allOrders] = await Promise.all([
            ordersCollection.find(query).sort({ createdAt: -1 }).toArray(),
            ordersCollection.find({}, { projection: { status: 1, total: 1 } }).toArray()
        ]);

        const stats = {
            totalOrders: allOrders.length,
            newOrders: allOrders.filter(o => (o.status || 'new') === 'new').length,
            activeOrders: allOrders.filter(o => o.status === 'processing' || o.status === 'shipped').length,
            completedOrders: allOrders.filter(o => o.status === 'completed').length,
            totalRevenue: allOrders
                .filter(o => o.status !== 'cancelled')
                .reduce((sum, o) => sum + (Number(o.total) || 0), 0)
        };

        res.json({ orders: orders.map(publicOrder), stats });
    } catch (error) {
        next(error);
    }
});

app.patch('/api/admin/orders/:id', requireAdmin, async (req, res, next) => {
    try {
        const orderId = String(req.params.id || '').trim();
        const status = typeof req.body?.status === 'string' ? req.body.status.trim() : '';

        if (!ORDER_STATUSES.has(status)) {
            return res.status(400).json({ error: 'Некорректный статус заявки' });
        }

        const updatedOrder = await ordersCollection.findOneAndUpdate(
            { id: orderId },
            { $set: { status, updatedAt: new Date().toISOString() } },
            { returnDocument: 'after' }
        );

        if (!updatedOrder) {
            return res.status(404).json({ error: 'Заявка не найдена' });
        }

        res.json({ order: publicOrder(updatedOrder) });
    } catch (error) {
        next(error);
    }
});

app.delete('/api/admin/orders/:id', requireAdmin, async (req, res, next) => {
    try {
        const orderId = String(req.params.id || '').trim();
        const result = await ordersCollection.deleteOne({ id: orderId });

        if (result.deletedCount === 0) {
            return res.status(404).json({ error: 'Заявка не найдена' });
        }

        res.json({ message: 'Заявка удалена', id: orderId });
    } catch (error) {
        next(error);
    }
});

app.post('/api/topup', requireAuth, async (req, res, next) => {
    try {
        const amount = req.body?.amount;
        if (!Number.isInteger(amount) || amount < 1 || amount > 10000) {
            return res.status(400).json({ error: 'Сумма: целое число от 1 до 10000' });
        }

        const updatedUser = await usersCollection.findOneAndUpdate(
            { id: req.user.id },
            { $inc: { balance: amount } },
            { returnDocument: 'after' }
        );

        if (!updatedUser) {
            return res.status(404).json({ error: 'Пользователь не найден' });
        }

        res.json({ user: publicUser(updatedUser) });
    } catch (error) {
        next(error);
    }
});

app.use('/api', (req, res) => {
    res.status(404).json({ error: 'API-маршрут не найден' });
});

app.use((req, res) => {
    res.status(404).send('Страница не найдена. Откройте главную страницу сайта.');
});

app.use((error, req, res, next) => {
    if (error.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Некорректный JSON' });
    }
    console.error(error);
    res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

async function startServer() {
    await connectDatabase();

    const server = app.listen(PORT, () => {
        console.log('----------------------------------');
        console.log('Auth Server успешно запущен!');
        console.log(`Сайт: http://localhost:${PORT}`);
        console.log(`База данных: MongoDB Atlas (${MONGODB_DB})`);
        console.log('----------------------------------');
    });

    const shutdown = async () => {
        server.close();
        if (mongoClient) {
            await mongoClient.close();
        }
        process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

if (require.main === module) {
    startServer().catch(error => {
        console.error('Не удалось запустить сервер:', error.message);
        process.exit(1);
    });
}

module.exports = app;
