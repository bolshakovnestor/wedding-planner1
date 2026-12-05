Розгорнута функція `wedding` у Supabase — це тонка обгортка, що імпортує зібраний `server/wedding.js`
з цього репо за конкретним комітом (через jsDelivr). Збірка: `npx esbuild supabase/functions/wedding/index.ts --bundle --format=esm --platform=neutral "--external:npm:*" --outfile=server/wedding.js`.
