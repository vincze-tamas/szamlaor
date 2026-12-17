# Számlaőr banki egyeztetési próba

1. Rögzítsük szintetikus tesztekben a könyvelt terhelés + pontos számlaszám + összeg + deviza szabályát, az ismétlődést, az ütközéseket és a kézi állapotok védelmét.
2. Készítsünk tiszta Node modult és egy futtatható, a Számlák exportált sorait és egyetlen számla tranzakcióit fogadó előnézetet. Kimenet: számlasor-azonosító és javaslat/kontrollok; nyers közlemény és banki azonosító nélkül.
3. Ellenőrizzük a CLI-t szintetikus bemenettel, futtassuk az összes meglévő tesztet, dokumentáljuk az éles bekötés határát. Most nincs banki lekérés, státuszírás vagy automatikus fizetési döntés.
