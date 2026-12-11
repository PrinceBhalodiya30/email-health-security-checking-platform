import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Request } from 'express';
import { AuthService } from '../../application/auth.service';
import { AuthenticatedContext } from '../../domain/auth.types';

export interface AuthenticatedRequest extends Request {
  authUser?: AuthenticatedContext;
  cookies: Record<string, string | undefined>;
}

export const ACCESS_COOKIE_NAME = 'ehp_access';
export const REFRESH_COOKIE_NAME = 'ehp_refresh';
export const CSRF_COOKIE_NAME = 'ehp_csrf';

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedContext => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.authUser) {
      throw new UnauthorizedException('Authentication required.');
    }
    return req.authUser;
  },
);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const rawToken = this.extractToken(req);

    if (!rawToken) {
      throw new UnauthorizedException('Authentication required.');
    }

    const session = await this.authService.authenticateAccessToken(
      rawToken,
      req.headers['x-user-activity'] === 'true',
    );
    if (!session) {
      throw new UnauthorizedException('Session is invalid or expired.');
    }

    req.authUser = {
      userId: session.user.id,
      email: session.user.email,
      platformRole: session.user.role,
      sessionId: session.sessionId,
    };
    return true;
  }

  private extractToken(req: AuthenticatedRequest): string | null {
    const cookieToken = req.cookies?.[ACCESS_COOKIE_NAME];
    if (typeof cookieToken === 'string' && cookieToken.length > 0) {
      return cookieToken;
    }

    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      return authHeader.slice('Bearer '.length).trim();
    }

    return null;
  }
}
