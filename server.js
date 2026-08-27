const express = require('express');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const QRCode = require('qrcode');

const app = express();
const PORT = process.env.PORT || 3000;

// ========== 数据库初始化 ==========
const db = new Database(path.join(__dirname, 'data', 'showcase.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS works (
    id TEXT PRIMARY KEY,
    student_name TEXT NOT NULL,
    class_name TEXT NOT NULL,
    work_type TEXT NOT NULL,
    file_path TEXT NOT NULL,
    original_filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    description TEXT DEFAULT '',
    created_at DATETIME DEFAULT (datetime('now', 'localtime'))
  )
`);

// ========== 文件上传配置 ==========
const storage = multer.diskStorage({
  destination: path.join(__dirname, 'uploads'),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const id = crypto.randomBytes(16).toString('hex');
    cb(null, id + ext);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (req, file, cb) => {
    const allowed = {
      'image/jpeg': true, 'image/png': true, 'image/gif': true, 'image/webp': true,
      'audio/mpeg': true, 'audio/wav': true, 'audio/ogg': true, 'audio/webm': true, 'audio/mp4': true,
      'application/pdf': true,
      'application/msword': true,
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': true,
      'application/vnd.ms-powerpoint': true,
      'application/vnd.openxmlformats-officedocument.presentationml.presentation': true,
      'text/plain': true
    };
    if (allowed[file.mimetype]) {
      cb(null, true);
    } else {
      cb(new Error('不支持的文件类型：' + file.mimetype));
    }
  }
});

// ========== 中间件 ==========
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use(express.static(path.join(__dirname, 'public')));

// ========== API 路由 ==========

// 上传作品
app.post('/api/works', upload.single('file'), (req, res) => {
  try {
    const { student_name, class_name, work_type, description } = req.body;
    
    if (!student_name || !student_name.trim()) {
      return res.status(400).json({ error: '请填写你的名字' });
    }
    if (!class_name || !class_name.trim()) {
      return res.status(400).json({ error: '请选择班级' });
    }
    if (!req.file) {
      return res.status(400).json({ error: '请选择要上传的文件' });
    }

    const id = crypto.randomBytes(8).toString('hex');
    
    const stmt = db.prepare(`
      INSERT INTO works (id, student_name, class_name, work_type, file_path, original_filename, mime_type, description)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run(
      id,
      student_name.trim(),
      class_name.trim(),
      work_type || 'file',
      req.file.filename,
      req.file.originalname,
      req.file.mimetype,
      (description || '').trim()
    );

    res.json({ success: true, id, message: '作品上传成功！' });
  } catch (err) {
    console.error('上传失败:', err);
    res.status(500).json({ error: '上传失败，请重试' });
  }
});

// 获取作品列表
app.get('/api/works', (req, res) => {
  try {
    const { class_name, sort } = req.query;
    
    let query = 'SELECT id, student_name, class_name, work_type, original_filename, mime_type, description, created_at FROM works';
    const params = [];
    
    if (class_name && class_name !== 'all') {
      query += ' WHERE class_name = ?';
      params.push(class_name);
    }
    
    query += ' ORDER BY created_at DESC';
    
    const works = db.prepare(query).all(...params);
    
    // 为每个作品生成文件访问URL
    const worksWithUrls = works.map(w => ({
      ...w,
      file_url: `/uploads/${db.prepare('SELECT file_path FROM works WHERE id = ?').get(w.id).file_path}`
    }));

    res.json(worksWithUrls);
  } catch (err) {
    console.error('获取列表失败:', err);
    res.status(500).json({ error: '获取作品列表失败' });
  }
});

// 获取班级列表
app.get('/api/classes', (req, res) => {
  try {
    const classes = db.prepare('SELECT DISTINCT class_name FROM works ORDER BY class_name').all();
    res.json(classes.map(c => c.class_name));
  } catch (err) {
    res.status(500).json({ error: '获取班级列表失败' });
  }
});

// 获取单个作品
app.get('/api/works/:id', (req, res) => {
  try {
    const work = db.prepare('SELECT * FROM works WHERE id = ?').get(req.params.id);
    if (!work) {
      return res.status(404).json({ error: '作品不存在' });
    }
    work.file_url = `/uploads/${work.file_path}`;
    res.json(work);
  } catch (err) {
    res.status(500).json({ error: '获取作品失败' });
  }
});

// 删除作品（简单管理密钥）
app.delete('/api/works/:id', (req, res) => {
  try {
    const { admin_key } = req.query;
    if (admin_key !== 'teacher2024') {
      return res.status(403).json({ error: '无权限删除' });
    }
    
    const work = db.prepare('SELECT * FROM works WHERE id = ?').get(req.params.id);
    if (!work) {
      return res.status(404).json({ error: '作品不存在' });
    }
    
    db.prepare('DELETE FROM works WHERE id = ?').run(req.params.id);
    
    // 尝试删除文件
    const fs = require('fs');
    const filePath = path.join(__dirname, 'uploads', work.file_path);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    
    res.json({ success: true, message: '作品已删除' });
  } catch (err) {
    res.status(500).json({ error: '删除失败' });
  }
});

// 生成二维码
app.get('/api/qrcode', async (req, res) => {
  try {
    const siteUrl = req.query.url || `http://localhost:${PORT}`;
    const qrDataUrl = await QRCode.toDataURL(siteUrl, { width: 400, margin: 2 });
    res.json({ qrcode: qrDataUrl, url: siteUrl });
  } catch (err) {
    res.status(500).json({ error: '生成二维码失败' });
  }
});

// 获取站点信息
app.get('/api/site-url', (req, res) => {
  const protocol = req.headers['x-forwarded-proto'] || req.protocol;
  const host = req.headers['x-forwarded-host'] || req.get('host');
  const siteUrl = `${protocol}://${host}`;
  res.json({ url: siteUrl });
});

// ========== 启动服务器 ==========
app.listen(PORT, () => {
  console.log(`📚 班级作品陈列室已启动: http://localhost:${PORT}`);
});