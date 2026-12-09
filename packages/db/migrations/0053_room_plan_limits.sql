-- D-25 / P13.13 (решение владельца 09.12.2026): «Совместная игра» есть на всех тарифах, кроме разового пропуска «Праздник».
-- Участников в одной игре и игр одного владельца одновременно: «Старт» 15 и 1, «Автор» 30 и 3, «Плюс» 50 и 5, «Про» 100 и 10.
-- Меняются только эти три ключа лимитов; остальное, в том числе поправленное в админке, не трогается.
UPDATE plans SET limits = limits || '{"rooms": true, "roomMembers": 15, "roomsConcurrent": 1}'::jsonb WHERE code = 'FREE';
UPDATE plans SET limits = limits || '{"rooms": false}'::jsonb WHERE code = 'PASS';
UPDATE plans SET limits = limits || '{"rooms": true, "roomMembers": 30, "roomsConcurrent": 3}'::jsonb WHERE code = 'AUTHOR';
UPDATE plans SET limits = limits || '{"rooms": true, "roomMembers": 50, "roomsConcurrent": 5}'::jsonb WHERE code = 'PLUS';
UPDATE plans SET limits = limits || '{"rooms": true, "roomMembers": 100, "roomsConcurrent": 10}'::jsonb WHERE code IN ('PRO', 'ADMIN');
