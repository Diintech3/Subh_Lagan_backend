import Template from '../models/Template.js';
import Store from '../models/Store.js';

export const DEFAULT_TEMPLATES = [
  {
    key: 'saree-t1',
    name: 'Classic Heritage Saree (Template 01)',
    description:
      'Original Subh Lagan Sarees storefront with royal maroon & gold aesthetic, 3D turntable hero showcase, category marquee, AI Virtual Fitting Room, and full e-commerce catalog.',
    storeType: 'saree',
    previewImage:
      'https://images.unsplash.com/photo-1610030469983-98e550d6193c?auto=format&fit=crop&w=1000&q=80',
    tags: ['Default', 'Heritage', '3D Hero', 'Royal Gold'],
    status: 'active',
    isDefault: true,
    isAvailableForClients: true,
    sortOrder: 1,
    version: '1.0.0',
  },
  {
    key: 'saree-t2',
    name: 'Editorial Women Couture (Template 02)',
    description:
      'Minimal luxury editorial storefront inspired by contemporary Indian couture houses. Features Crimson Pro & Karla typography, transparent-to-frosted dual header, full-bleed hero, 3-column lookbook carousels, zero-gutter catalog wall, and slide-over filter drawer.',
    storeType: 'saree',
    previewImage:
      'https://images.unsplash.com/photo-1617627143750-d86bc21e42bb?auto=format&fit=crop&w=1000&q=80',
    tags: ['New', 'Editorial', 'Minimal Luxury', 'Lookbook Grid'],
    status: 'active',
    isDefault: false,
    isAvailableForClients: true,
    sortOrder: 2,
    version: '1.0.0',
  },
];

// Idempotent startup seed — never overwrites admin customizations
export const seedDefaultTemplates = async () => {
  try {
    for (const tpl of DEFAULT_TEMPLATES) {
      const exists = await Template.findOne({ key: tpl.key });
      if (!exists) {
        await Template.create(tpl);
        console.log(`[Template] Seeded template: ${tpl.name} (${tpl.key})`);
      }
    }
  } catch (err) {
    console.error('[Template] Error seeding templates:', err.message);
  }
};

// Helper: find default template key for a given storeType
export const getDefaultTemplateKeyForType = async (storeType = 'saree') => {
  const def = await Template.findOne({ storeType, isDefault: true, status: 'active' }).lean();
  if (def?.key) return def.key;
  const anyActive = await Template.findOne({ storeType, status: 'active' })
    .sort({ sortOrder: 1, createdAt: 1 })
    .lean();
  if (anyActive?.key) return anyActive.key;
  return storeType === 'saree' ? 'saree-t1' : 'saree-t1';
};

// @desc    Get templates list (Public/Client gets only active & available; Admin/SuperAdmin can see all)
// @route   GET /api/templates
// @access  Public / Optional Auth
export const getTemplates = async (req, res, next) => {
  try {
    const { storeType, status, includeAll } = req.query;
    const isAdminUser = req.user && ['admin', 'superadmin'].includes(req.user.role);

    const filter = {};
    if (storeType && storeType !== 'all') {
      filter.storeType = storeType.toLowerCase().trim();
    }

    if (isAdminUser && includeAll === 'true') {
      if (status && status !== 'all') {
        filter.status = status;
      }
    } else if (isAdminUser && status && status !== 'all') {
      filter.status = status;
    } else {
      filter.status = 'active';
      filter.isAvailableForClients = true;
    }

    const templates = await Template.find(filter)
      .sort({ storeType: 1, isDefault: -1, sortOrder: 1, createdAt: 1 })
      .lean();

    // Attach live store usage counts for admin overview
    let templatesWithUsage = templates;
    if (isAdminUser) {
      const counts = await Store.aggregate([
        {
          $group: {
            _id: { $ifNull: ['$activeTemplateKey', 'saree-t1'] },
            count: { $sum: 1 },
          },
        },
      ]);
      const countMap = counts.reduce((acc, row) => {
        acc[row._id] = row.count;
        return acc;
      }, {});
      templatesWithUsage = templates.map((t) => ({
        ...t,
        storesUsingCount: countMap[t.key] || 0,
      }));
    }

    res.status(200).json({
      success: true,
      count: templatesWithUsage.length,
      templates: templatesWithUsage,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get single template by key
// @route   GET /api/templates/:key
// @access  Public
export const getTemplateByKey = async (req, res, next) => {
  try {
    const cleanKey = (req.params.key || '').toLowerCase().trim();
    const template = await Template.findOne({ key: cleanKey }).lean();
    if (!template) {
      return res.status(404).json({ success: false, message: 'Template not found' });
    }
    res.status(200).json({ success: true, template });
  } catch (error) {
    next(error);
  }
};

// @desc    Create a new template record (Admin / SuperAdmin)
// @route   POST /api/templates
// @access  Private (Admin / SuperAdmin)
export const createTemplate = async (req, res, next) => {
  try {
    const {
      key,
      name,
      description = '',
      storeType = 'saree',
      previewImage = '',
      demoUrl = '',
      tags = [],
      status = 'active',
      isDefault = false,
      isAvailableForClients = true,
      sortOrder = 0,
      version = '1.0.0',
    } = req.body;

    if (!key || !name) {
      return res.status(400).json({
        success: false,
        message: 'Template key and name are required',
      });
    }

    const cleanKey = key
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9-_]/g, '-')
      .replace(/-+/g, '-');

    const exists = await Template.findOne({ key: cleanKey });
    if (exists) {
      return res.status(400).json({
        success: false,
        message: `Template key "${cleanKey}" already exists`,
      });
    }

    if (isDefault) {
      await Template.updateMany({ storeType }, { $set: { isDefault: false } });
    }

    const normalizedTags = Array.isArray(tags)
      ? tags.map((t) => String(t).trim()).filter(Boolean)
      : String(tags || '')
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);

    const template = await Template.create({
      key: cleanKey,
      name: name.trim(),
      description: description.trim(),
      storeType,
      previewImage: previewImage.trim(),
      demoUrl: demoUrl.trim(),
      tags: normalizedTags,
      status: isDefault ? 'active' : status,
      isDefault: Boolean(isDefault),
      isAvailableForClients: Boolean(isAvailableForClients),
      sortOrder: Number(sortOrder) || 0,
      version: version.trim() || '1.0.0',
    });

    res.status(201).json({
      success: true,
      message: 'Template created successfully',
      template,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Update template metadata / availability / status (Admin / SuperAdmin)
// @route   PUT /api/templates/:id
// @access  Private (Admin / SuperAdmin)
export const updateTemplate = async (req, res, next) => {
  try {
    const template = await Template.findById(req.params.id);
    if (!template) {
      return res.status(404).json({ success: false, message: 'Template not found' });
    }

    const {
      name,
      description,
      previewImage,
      demoUrl,
      tags,
      status,
      isDefault,
      isAvailableForClients,
      sortOrder,
      version,
    } = req.body;

    if (status === 'inactive' && template.isDefault) {
      return res.status(400).json({
        success: false,
        message: 'Cannot deactivate the default template. Set another default first.',
      });
    }

    if (name !== undefined) template.name = name.trim();
    if (description !== undefined) template.description = description.trim();
    if (previewImage !== undefined) template.previewImage = previewImage.trim();
    if (demoUrl !== undefined) template.demoUrl = demoUrl.trim();
    if (sortOrder !== undefined) template.sortOrder = Number(sortOrder) || 0;
    if (version !== undefined) template.version = String(version).trim();
    if (isAvailableForClients !== undefined) {
      template.isAvailableForClients = Boolean(isAvailableForClients);
    }
    if (tags !== undefined) {
      template.tags = Array.isArray(tags)
        ? tags.map((t) => String(t).trim()).filter(Boolean)
        : String(tags || '')
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean);
    }

    if (isDefault === true && !template.isDefault) {
      await Template.updateMany(
        { storeType: template.storeType, _id: { $ne: template._id } },
        { $set: { isDefault: false } }
      );
      template.isDefault = true;
      template.status = 'active';
    } else if (status !== undefined) {
      template.status = status;
    }

    await template.save();

    res.status(200).json({
      success: true,
      message: 'Template updated successfully',
      template,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Set a template as default for its storeType (Admin / SuperAdmin)
// @route   PUT /api/templates/:id/set-default
// @access  Private (Admin / SuperAdmin)
export const setDefaultTemplate = async (req, res, next) => {
  try {
    const template = await Template.findById(req.params.id);
    if (!template) {
      return res.status(404).json({ success: false, message: 'Template not found' });
    }

    await Template.updateMany(
      { storeType: template.storeType },
      { $set: { isDefault: false } }
    );
    template.isDefault = true;
    template.status = 'active';
    await template.save();

    res.status(200).json({
      success: true,
      message: `"${template.name}" is now the default template for ${template.storeType} stores.`,
      template,
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Delete a template record (protects default & built-in saree-t1)
// @route   DELETE /api/templates/:id
// @access  Private (Admin / SuperAdmin)
export const deleteTemplate = async (req, res, next) => {
  try {
    const template = await Template.findById(req.params.id);
    if (!template) {
      return res.status(404).json({ success: false, message: 'Template not found' });
    }

    if (template.isDefault || template.key === 'saree-t1') {
      return res.status(400).json({
        success: false,
        message: 'Cannot delete the default or core Template 01.',
      });
    }

    const fallbackKey = await getDefaultTemplateKeyForType(template.storeType);
    await Store.updateMany(
      { activeTemplateKey: template.key },
      { $set: { activeTemplateKey: fallbackKey, templateUpdatedAt: new Date() } }
    );

    await Template.findByIdAndDelete(req.params.id);

    res.status(200).json({
      success: true,
      message: 'Template deleted and assigned stores moved to default template.',
    });
  } catch (error) {
    next(error);
  }
};
