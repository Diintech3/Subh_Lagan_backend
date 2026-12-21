import User from '../models/User.js';

export const initDefaultUsers = async () => {
  try {
    // 1. Ensure SuperAdmin from environment variables (no hardcoded credentials)
    const superAdminEmail = (process.env.SUPERADMIN_EMAIL || '').trim().toLowerCase();
    const superAdminPassword = process.env.SUPERADMIN_PASSWORD || '';

    if (!superAdminEmail || !superAdminPassword) {
      console.warn('⚠ SUPERADMIN_EMAIL or SUPERADMIN_PASSWORD not set in .env; skipping SuperAdmin sync.');
    } else {
      let superAdminUser = await User.findOne({ email: superAdminEmail }).select('+password');
      if (!superAdminUser) {
        superAdminUser = await User.findOne({ role: 'superadmin' }).select('+password');
      }

      if (!superAdminUser) {
        await User.create({
          name: 'Chief SuperAdmin',
          email: superAdminEmail,
          phone: '+91 99999 11111',
          password: superAdminPassword,
          role: 'superadmin',
          accountStatus: 'active',
          notes: 'Master Superadmin of the platform',
        });
        console.log(`✓ SuperAdmin synced from .env: ${superAdminEmail}`);
      } else {
        let needSave = false;
        if (superAdminUser.email !== superAdminEmail) {
          superAdminUser.email = superAdminEmail;
          needSave = true;
        }
        if (superAdminUser.role !== 'superadmin') {
          superAdminUser.role = 'superadmin';
          needSave = true;
        }
        if (superAdminUser.accountStatus !== 'active') {
          superAdminUser.accountStatus = 'active';
          needSave = true;
        }
        const passwordMatches = superAdminUser.password
          ? await superAdminUser.matchPassword(superAdminPassword)
          : false;
        if (!passwordMatches) {
          superAdminUser.password = superAdminPassword;
          needSave = true;
        }
        if (needSave) {
          await superAdminUser.save();
          console.log(`✓ SuperAdmin credentials updated from .env: ${superAdminEmail}`);
        }
      }
    }

    // 2. Ensure Admin
    const adminExists = await User.findOne({ email: 'admin@subhlagansarees.com' });
    if (!adminExists) {
      await User.create({
        name: 'Senior Admin Manager',
        email: 'admin@subhlagansarees.com',
        phone: '+91 98765 00000',
        password: 'admin123',
        role: 'admin',
        storeName: 'Subh Lagan Sarees',
        accountStatus: 'active',
        notes: 'Platform Administrator',
      });
      console.log('✓ Default Admin seeded: admin@subhlagansarees.com');
    } else {
      let needSave = false;
      if (adminExists.role !== 'admin') {
        adminExists.role = 'admin';
        needSave = true;
      }
      if (adminExists.accountStatus !== 'active') {
        adminExists.accountStatus = 'active';
        needSave = true;
      }
      if (!adminExists.storeName) {
        adminExists.storeName = 'Subh Lagan Sarees';
        needSave = true;
      }
      if (needSave) await adminExists.save();
    }

    // 3. Ensure Client
    const clientExists = await User.findOne({ email: 'client@subhlagansarees.com' });
    if (!clientExists) {
      await User.create({
        name: 'Boutique Owner (Client)',
        email: 'client@subhlagansarees.com',
        phone: '+91 81475 40362',
        password: 'client123',
        role: 'client',
        storeName: 'Subh Lagan Sarees Flagship',
        credits: 250,
        accountStatus: 'active',
        notes: 'Primary Client Store',
      });
      console.log('✓ Default Client seeded: client@subhlagansarees.com');
    } else {
      let needSave = false;
      if (clientExists.role !== 'client') {
        clientExists.role = 'client';
        needSave = true;
      }
      if (clientExists.accountStatus !== 'active') {
        clientExists.accountStatus = 'active';
        needSave = true;
      }
      if (needSave) await clientExists.save();
    }
  } catch (err) {
    console.error('Warning in initDefaultUsers:', err.message);
  }
};

